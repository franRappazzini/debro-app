import copy
import sys
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / ".github"))
from development_merge import Ineligible, integrate, path_family, validate_files


REPO = "owner/broker"
PULL = f"repos/{REPO}/pulls/313"
HEAD = "a" * 40
BASE = "b" * 40
MERGE = "c" * 40
SQUASH = "d" * 40
ADVANCED = "e" * 40


def text_change(path, before="", after="", status="modified", **extra):
    lines = ["@@ -1 +1 @@"]
    lines.extend(f"-{line}" for line in before.splitlines())
    lines.extend(f"+{line}" for line in after.splitlines())
    return {"filename": path, "status": status, "sha": "new" if after else "old",
            "additions": len(after.splitlines()), "deletions": len(before.splitlines()),
            "patch": "\n".join(lines), **extra}


def validate_change(change, old_mode="100644", new_mode="100644"):
    path, status = change["filename"], change["status"]
    old_path = change.get("previous_filename", path)
    before = {} if status == "added" else {old_path: (old_mode, "old")}
    after = {} if status == "removed" else {path: (new_mode, change["sha"])}
    validate_files([change], 1, before, after)


class DevelopmentMergeTest(unittest.TestCase):
    def setUp(self):
        self.pr = {
            "state": "open",
            "draft": False,
            "head": {"sha": HEAD, "ref": "issue-313-fixture", "repo": {"full_name": REPO}},
            "base": {"sha": BASE, "ref": "development", "repo": {"full_name": REPO}},
            "body": f"Reviewed.\n\nDevelopment auto-merge head: {HEAD}",
            "mergeable": True,
            "merge_commit_sha": MERGE,
            "changed_files": 1,
            "labels": [{"name": "risk:low"}],
        }
        self.final_pr = copy.deepcopy(self.pr)
        self.merge_commit = {"parents": [{"sha": BASE}, {"sha": HEAD}], "tree": {"sha": "tree"}}
        self.compare_base = BASE
        self.old_tree = self.tree("base-tree", "old")
        self.new_tree = self.tree("tree", "new")
        self.squash_commit = {"parents": [{"sha": BASE}], "tree": {"sha": "tree"}}
        self.branch_sha = BASE
        self.files = [text_change("app/broker/discover.css", ".name { color: red }", ".name { color: blue }")]
        self.merge_requests = []
        self.pr_reads = 0

    @staticmethod
    def tree(sha, blob):
        return {"sha": sha, "truncated": False, "tree": [
            {"path": "app/broker/discover.css", "mode": "100644", "type": "blob", "sha": blob}
        ]}

    def api(self, path, *args):
        if path == PULL:
            self.pr_reads += 1
            return self.pr if self.pr_reads == 1 else self.final_pr
        if path == f"repos/{REPO}/git/commits/{MERGE}":
            return self.merge_commit
        if path == f"repos/{REPO}/compare/{BASE}...{MERGE}":
            return {"merge_base_commit": {"sha": self.compare_base}, "files": self.files}
        if path == f"repos/{REPO}/git/commits/{BASE}":
            return {"tree": {"sha": "base-tree"}}
        if path == f"repos/{REPO}/git/trees/base-tree?recursive=1":
            return self.old_tree
        if path == f"repos/{REPO}/git/trees/tree?recursive=1":
            return self.new_tree
        if path == f"repos/{REPO}/git/ref/heads/development":
            return {"object": {"sha": self.branch_sha}}
        if path == f"{PULL}/merge":
            self.merge_requests.append(args)
            self.branch_sha = SQUASH
            return {"merged": True, "sha": SQUASH}
        if path == f"repos/{REPO}/git/commits/{SQUASH}":
            return self.squash_commit
        if path == f"repos/{REPO}/compare/{SQUASH}...development":
            return {"status": "identical"}
        self.fail(f"Unexpected API request {path}")

    def run_gate(self):
        integrate(REPO, 313, HEAD, BASE, MERGE, api=self.api)

    def assert_refused(self, reason):
        with self.assertRaisesRegex(Ineligible, reason):
            self.run_gate()
        self.assertEqual(self.merge_requests, [])

    def test_ordinary_pr_is_squashed_with_head_pin(self):
        self.run_gate()
        self.assertEqual(self.merge_requests, [
            ("--method", "PUT", "-f", f"sha={HEAD}", "-f", "merge_method=squash"),
        ])

    def test_external_pr_cannot_merge(self):
        self.pr["head"]["repo"]["full_name"] = "fork/broker"
        self.assert_refused("outside Development")

    def test_pr_retargeted_to_release_cannot_merge(self):
        self.final_pr["base"]["ref"] = "staging"
        self.assert_refused("outside Development")

    def test_current_draft_cannot_merge_after_eligible_event(self):
        self.final_pr["draft"] = True
        self.assert_refused("closed or draft")

    def test_head_changed_during_gate(self):
        self.final_pr["head"]["sha"] = ADVANCED
        self.assert_refused("head or base advanced")

    def test_live_base_changed_before_integration(self):
        self.branch_sha = ADVANCED
        self.assert_refused("Development advanced")

    def test_serialized_second_pr_needs_fresh_ci(self):
        self.run_gate()
        self.merge_requests.clear()
        self.pr_reads = 0
        self.assert_refused("Development advanced")

    def test_live_merge_revision_changed(self):
        self.final_pr["merge_commit_sha"] = ADVANCED
        self.assert_refused("differs from the validated revision")

    def test_tested_merge_parents_match_head_and_base_in_order(self):
        self.merge_commit["parents"].reverse()
        self.assert_refused("expected base and head merge")

    def test_high_risk_label_vetoes_ordinary_diff(self):
        self.pr["labels"] = [{"name": "risk:high"}]
        self.assert_refused("High-risk label")

    def test_late_high_risk_label_vetoes_ordinary_diff(self):
        self.final_pr["labels"].append({"name": "risk:high"})
        self.assert_refused("High-risk label")
        self.assertEqual(self.pr_reads, 2)

    def test_stale_attestation_cannot_merge_new_head(self):
        self.pr["body"] = f"Development auto-merge head: {ADVANCED}"
        self.assert_refused("eligibility is absent")

    def test_incomplete_changed_files_cannot_merge(self):
        self.pr["changed_files"] = 2
        self.assert_refused("inventory is incomplete")

    def test_comparison_is_pinned_to_tested_base(self):
        self.compare_base = ADVANCED
        self.assert_refused("Comparison did not use")

    def test_incomplete_tree_cannot_merge(self):
        self.new_tree["truncated"] = True
        self.assert_refused("Validated tree inventory is incomplete")

    def test_missing_file_in_comparison_cannot_merge(self):
        self.new_tree["tree"].append(
            {"path": ".github/workflows/ci.yml", "mode": "100644", "type": "blob", "sha": "new"}
        )
        self.assert_refused("inconsistent with the validated trees")

    def test_attestation_cannot_authorize_sensitive_behavior(self):
        self.files[0] = text_change("app/broker/discover.css", "color: red;", "window.fetch(path);")
        self.assert_refused("Possible privilege or financial behavior")

    def test_post_merge_audit_detects_external_base_race(self):
        self.squash_commit["parents"] = [{"sha": ADVANCED}]
        with self.assertRaisesRegex(RuntimeError, "Inspect immediately"):
            self.run_gate()


class ChangeClassificationTest(unittest.TestCase):
    def test_ordinary_source_data_tests_and_docs(self):
        for path, source in (
            ("app/broker/discover/price-card.tsx", '\'use client\';\nexport const Card = () => <Price />;'),
            ("components/ui/NoticeStack.tsx", "export const NoticeStack = () => <aside />;"),
            ("app/broker/use-catalog-sort.ts", "export const useCatalogSort = () => useMemo(sortRows, []);"),
            ("lib/data/read-listed-assets.mts", 'return getPublicCatalog("listed");'),
            ("lib/data/refresh-loop.mts", "return Math.min(timeout, maxDelay);"),
            ("tests/ui/catalog-filter.test.mts", 'test("filters by issuer", () => assert.equal(total, 5));'),
            ("tests/catalog-reader.test.mts", 'test("ignores an empty catalog", async () => assert.deepEqual(await read(), []));'),
            ("scripts/check-catalog-filter-browser.mjs", "await page.getByText(name).click();"),
            ("lib/market-data/issuer-classification.snapshot.json", '{"issuer":"stock"}'),
            ("docs/market-observation-cache.md", "# Cache refresh"),
            ("docs/reference/catalog-contract.md", "# Catalog contracts"),
            ("docs/evidence/catalog/parity.tsv", "issuer\tmint"),
        ):
            with self.subTest(path=path):
                validate_change(text_change(path, after=source, status="added"))

    def test_manual_gates_and_unknown_paths(self):
        for path in (
            ".factory/README.md", ".github/workflows/ci.yml", ".github/development_merge.py",
            "AGENTS.md", "docs/GITHUB_WORKFLOW.md", "docs/brain/INTEGRATIONS.md",
            "docs/security/SECURITY_RULES.md", "lib/auth/server.ts", "lib/transactions/wallet.mts",
            "lib/portfolio/holdings.mts", "lib/market-data/web-server.ts", "app/api/assets/market-data/route.ts",
            "app/broker/investment-order.tsx", "app/broker/wallet-session.tsx", "app/broker/verified-layout.tsx",
            "app/broker/NewTrace/route.ts", "app/broker/new-area/layout.tsx", "app/broker/TransferDialog.tsx",
            "lib/data/queries.mts", "tests/security/controls.test.mts", "tests/transaction-wire.test.mts",
            "scripts/check-auth-http.mjs", "scripts/check-transaction-postgres.sh", "vercel.json",
            ".env.example", "db/migrations/0007_jupiter_main_quota.sql", "unknown.md",
        ):
            with self.subTest(path=path), self.assertRaisesRegex(Ineligible, "integration|classification"):
                path_family(path)

    def test_rename_checks_both_paths_and_keeps_same_family(self):
        for old_path, new_path in (
            (".factory/test.md", "docs/evidence/test.md"),
            ("docs/evidence/test.md", "docs/brain/test.md"),
            ("docs/evidence/test.md", "components/ui/Test.tsx"),
            (None, "docs/evidence/test.md"),
        ):
            with self.subTest(old=old_path, new=new_path), self.assertRaises(Ineligible):
                validate_change(text_change(new_path, status="renamed", previous_filename=old_path))
        validate_change({
            "filename": "components/ui/Stack.tsx", "status": "renamed", "previous_filename": "components/ui/List.tsx",
            "additions": 0, "deletions": 0, "sha": "old",
        })

    def test_sensitive_changes_in_ordinary_paths_fall_back_to_owner(self):
        for source in (
            '"use server";',
            'import { cookies } from "next/headers";',
            "if (process.env.JUPITER_MARKET_DATA_ENABLED) activate();",
            'return fetch("/api/trading/canary-review");',
            "const before = minimumOutputAtoms;",
            "await signTransaction(packet);",
        ):
            with self.subTest(source=source), self.assertRaisesRegex(Ineligible, "Possible privilege or financial"):
                validate_change(text_change("app/broker/discover/panel.tsx", after=source, status="added"))

        with self.assertRaisesRegex(Ineligible, "Possible privilege or financial"):
            validate_change(text_change("app/broker/discover/panel.tsx",
                                        before="if (!verifyIdentity()) return null;", after="render();"))
        with self.assertRaisesRegex(Ineligible, "Existing client boundary"):
            validate_change(text_change("app/broker/discover/panel.tsx", before='"use client";', after="render();"))

    def test_test_control_changes_and_removal_require_owner(self):
        for code in (
            'test.skip("regression", testBody);',
            'describe.only("regression", suiteBody);',
            "test(name, {\n  skip: condition,\n}, testBody);",
            "process.exit(0);",
            'import { spawn } from "node:child_process";',
            'await writeFile(config, "fixture");',
            "chmodSync(path, 0o755);",
            "const file = process.env.GITHUB_OUTPUT;",
        ):
            with self.subTest(code=code), self.assertRaisesRegex(Ineligible, "Test removal"):
                validate_change(text_change("tests/catalog-reader.test.mts", after=code, status="added"))
        with self.assertRaisesRegex(Ineligible, "Test removal"):
            validate_change(text_change("tests/catalog-reader.test.mts", before="test(name, testBody);",
                                        status="removed"))

    def test_missing_truncated_and_nonregular_changes_require_owner(self):
        file_change = text_change("app/broker/discover/panel.tsx", after="render();", status="added")
        with self.assertRaisesRegex(Ineligible, "complete text patch"):
            validate_change(dict(file_change, patch=None))
        with self.assertRaisesRegex(Ineligible, "complete text patch"):
            validate_change(dict(file_change, additions=2))
        with self.assertRaisesRegex(Ineligible, "validated trees"):
            validate_files([file_change], 1, {}, {file_change["filename"]: ("100644", "unexpected")})
        for mode in ("100755", "120000", "160000"):
            with self.subTest(mode=mode), self.assertRaisesRegex(Ineligible, "Non-regular or executable"):
                validate_change(file_change, new_mode=mode)

    def test_binary_evidence_is_bounded_to_regular_images(self):
        image = {"filename": "docs/evidence/catalog/390.png", "status": "added", "sha": "new",
                 "additions": 0, "deletions": 0}
        validate_change(image)
        with self.assertRaisesRegex(Ineligible, "Non-regular"):
            validate_change(image, new_mode="120000")
        with self.assertRaisesRegex(Ineligible, "complete text patch"):
            validate_change(dict(image, filename="docs/evidence/catalog/result.json"))


class WorkflowWiringTest(unittest.TestCase):
    def test_readiness_events_and_integration_after_both_required_jobs(self):
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        self.assertIn("types: [opened, synchronize, reopened, ready_for_review]", workflow)
        job = workflow.split("\n  merge-development:", 1)[1].split("\n  merge-dev3:", 1)[0]
        self.assertIn("needs: [foundation, quality]", job)
        self.assertIn("success() &&", job)
        self.assertIn("github.event.pull_request.draft == false", job)
        self.assertIn("group: ci-development-integration", job)
        self.assertIn("cancel-in-progress: false", job)
        self.assertIn("format('ci-development-pr-{0}', github.event.pull_request.number)", workflow)
        self.assertIn(
            "cancel-in-progress: ${{ github.event_name == 'pull_request' && github.base_ref != 'development' }}",
            workflow,
        )

    def test_other_branches_ready_event_cannot_status_existing_checks(self):
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        for job, name in (
            ("foundation", "foundation"),
            ("quality", "quality"),
            ("merge-development", "Development"),
            ("merge-dev3", "dev3"),
        ):
            with self.subTest(job=job):
                self.assertIn(
                    f"  {job}:\n"
                    "    name: >-\n"
                    "      ${{ (github.event.action == 'ready_for_review' && github.base_ref != 'development')\n"
                    f"          && 'Ignored readiness event ({name})'",
                    workflow,
                )
