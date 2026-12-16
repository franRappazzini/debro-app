import copy
import sys
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / ".github"))
from development_merge import Ineligible, integrate, validate_files


REPO = "owner/broker"
PULL = f"repos/{REPO}/pulls/313"
HEAD = "a" * 40
BASE = "b" * 40
MERGE = "c" * 40
SQUASH = "d" * 40
ADVANCED = "e" * 40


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
        }
        self.final_pr = copy.deepcopy(self.pr)
        self.merge_commit = {"parents": [{"sha": BASE}, {"sha": HEAD}], "tree": {"sha": "tree"}}
        self.squash_commit = {"parents": [{"sha": BASE}], "tree": {"sha": "tree"}}
        self.branch_sha = BASE
        self.files = [[{"filename": "app/broker/discover.css", "status": "modified"}]]
        self.merge_requests = []
        self.pr_reads = 0

    def api(self, path, *args):
        if path == PULL:
            self.pr_reads += 1
            return self.pr if self.pr_reads == 1 else self.final_pr
        if path == f"repos/{REPO}/git/commits/{MERGE}":
            return self.merge_commit
        if path == f"{PULL}/files?per_page=100":
            self.assertEqual(args, ("--paginate", "--slurp"))
            return self.files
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

    def test_stale_attestation_cannot_merge_new_head(self):
        self.pr["body"] = f"Development auto-merge head: {ADVANCED}"
        self.assert_refused("eligibility is absent")

    def test_incomplete_changed_files_cannot_merge(self):
        self.pr["changed_files"] = 2
        self.assert_refused("inventory is incomplete")

    def test_post_merge_audit_detects_external_base_race(self):
        self.squash_commit["parents"] = [{"sha": ADVANCED}]
        with self.assertRaisesRegex(RuntimeError, "Inspect immediately"):
            self.run_gate()


class ChangeClassificationTest(unittest.TestCase):
    def test_ordinary_ui_and_evidence(self):
        validate_files(
            [[
                {"filename": "app/broker/discover.css", "status": "modified"},
                {"filename": "docs/evidence/discover/390.png", "status": "added"},
            ]],
            2,
        )

    def test_manual_gates_and_unknown_paths(self):
        for path in (
            ".factory/README.md", ".github/workflows/ci.yml", ".github/development_merge.py",
            "AGENTS.md", "docs/GITHUB_WORKFLOW.md", "docs/brain/INTEGRATIONS.md",
            "docs/security/SECURITY_RULES.md", "lib/auth/server.ts", "lib/transactions/wallet.mts",
            "lib/portfolio/holdings.mts", "lib/market-data/server.ts", "vercel.json",
            ".env.example", "db/migrations/0007_jupiter_main_quota.sql", "unknown.md",
        ):
            with self.subTest(path=path), self.assertRaisesRegex(Ineligible, "outside ordinary"):
                validate_files([[{"filename": path, "status": "modified"}]], 1)

    def test_rename_checks_both_paths(self):
        for old_path, new_path in (
            (".factory/test.md", "docs/evidence/test.md"),
            ("docs/evidence/test.md", "docs/brain/test.md"),
            (None, "docs/evidence/test.md"),
        ):
            with self.subTest(old=old_path, new=new_path), self.assertRaises(Ineligible):
                validate_files([[{
                    "filename": new_path, "previous_filename": old_path, "status": "renamed",
                }]], 1)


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
