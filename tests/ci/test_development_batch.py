"""Exercise the proposal with real commits and a disposable Development ref."""
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
from subprocess import CalledProcessError
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / ".github"), str(ROOT / ".factory/dry-run")]

from development_batch import CHECKS, REF, Candidate, DryRun, Evidence, Scope
from development_merge import Ineligible


class DevelopmentBatchTest(unittest.TestCase):
    def setUp(self):
        self.now = 100
        self.records = {}
        self.runbook = DryRun(owner=1, reviewers={2, 3, 4, 5}, clock=lambda: self.now,
                              trusted_evidence=self.records.get)
        self.addCleanup(self.runbook.directory.cleanup)
        self.git = self.runbook.git
        self.empty = self.git("mktree", input="")
        self.base = self.git("commit-tree", self.empty, "-m", "base")
        self.git("update-ref", REF, self.base)

    def candidate(self, number=10, path="docs/guides/example.md"):
        base = self.base
        blob = self.git("hash-object", "-w", "--stdin", input=f"PR {number}\n")
        self.git("read-tree", base)
        self.git("update-index", "--add", "--cacheinfo", f"100644,{blob},{path}")
        tree = self.git("write-tree")
        head = self.git("commit-tree", tree, "-p", base, "-m", "head")
        merged_tree = self.git("merge-tree", "--write-tree", base, head)
        merge = self.git("commit-tree", merged_tree, "-p", base, "-p", head, "-m", "CI")
        candidate = Candidate(number, head, author=3, deliverer=4)
        scope = Scope(number, candidate.branch, 100, frozenset({path}))
        return candidate, Evidence(candidate, 2, True, base, merge, frozenset(CHECKS), scope)

    def grant(self, *candidates):
        self.runbook.authorize(1, "batch", candidates, 200, merger=5)

    def integrate(self, batch, candidate, evidence, **kwargs):
        self.records[evidence] = evidence
        return self.runbook.integrate(batch, candidate, evidence, actor=5, **kwargs)

    def test_consumption_and_fresh_ci_for_second_member(self):
        first, first_ci = self.candidate()
        second, stale_ci = self.candidate(11, "docs/guides/second.md")
        self.grant(first_ci.scope, stale_ci.scope)
        integrated = self.integrate("batch", first, first_ci)
        self.assertEqual(self.git("rev-parse", f"{integrated}^"), self.base)
        self.assertEqual(self.git("rev-parse", f"{integrated}^{{tree}}"),
                         self.git("rev-parse", f"{first_ci.merge}^{{tree}}"))
        with self.assertRaises(Ineligible):
            self.integrate("batch", first, first_ci)
        with self.assertRaises(Ineligible):
            self.integrate("batch", second, stale_ci)
        tree = self.git("merge-tree", "--write-tree", integrated, second.head)
        merge = self.git("commit-tree", tree, "-p", integrated, "-p", second.head, "-m", "CI")
        fresh_ci = replace(stale_ci, base=integrated, merge=merge)
        self.integrate("batch", second, fresh_ci)

    def test_stacked_delta_excludes_already_squashed_paths(self):
        first, first_ci = self.candidate()
        self.grant(first_ci.scope)
        squash = self.integrate("batch", first, first_ci)
        self.base = first.head
        second, second_ci = self.candidate(11, "app/api/held/route.ts")
        tree = self.git("merge-tree", "--write-tree", squash, second.head)
        merge = self.git("commit-tree", tree, "-p", squash, "-p", second.head, "-m", "stacked CI")
        refreshed = replace(second_ci, base=squash, merge=merge)
        self.runbook.authorize(1, "stack", [refreshed.scope], 200, merger=5)
        self.integrate("stack", second, refreshed)

    def test_atomic_base_check_after_final_read(self):
        candidate, evidence = self.candidate()
        self.grant(evidence.scope)
        winner = self.git("commit-tree", self.empty, "-p", self.base, "-m", "outside writer")
        with self.assertRaises(CalledProcessError) as failure:
            self.integrate("batch", candidate, evidence,
                                   before_update=lambda: self.git("update-ref", REF, winner, self.base))
        self.assertIn("but expected", failure.exception.stderr)
        self.assertEqual(self.git("rev-parse", REF), winner)

    def test_two_concurrent_attempts_against_same_base(self):
        first, first_ci = self.candidate()
        second, second_ci = self.candidate(11, "docs/guides/second.md")
        self.grant(first_ci.scope)
        self.runbook.authorize(1, "other", [second_ci.scope], 200, merger=5)
        with ThreadPoolExecutor(2) as pool:
            futures = [pool.submit(self.integrate, *attempt) for attempt in
                       [("batch", first, first_ci), ("other", second, second_ci)]]
        self.assertEqual(sum(f.exception() is None for f in futures), 1)
        self.assertEqual(sum(isinstance(f.exception(), Ineligible) for f in futures), 1)
        self.assertEqual(self.git("rev-parse", REF), next(f.result() for f in futures if not f.exception()))

    def test_order_actor_and_evidence_source(self):
        first, first_ci = self.candidate()
        second, second_ci = self.candidate(11, "docs/guides/second.md")
        self.grant(first_ci.scope, second_ci.scope)
        with self.assertRaisesRegex(Ineligible, "out-of-order"):
            self.integrate("batch", second, second_ci)
        with self.assertRaisesRegex(Ineligible, "Independent"):
            self.runbook.integrate("batch", first, "PR-body-claim", actor=5)
        self.records[first_ci] = first_ci
        with self.assertRaisesRegex(Ineligible, "authorization"):
            self.runbook.integrate("batch", first, first_ci, actor=2)
        self.assertEqual(self.git("rev-parse", REF), self.base)

    def test_held_scope_rejects_unapproved_delta(self):
        candidate, evidence = self.candidate(path="app/api/held/route.ts")
        scope = replace(evidence.scope, paths=frozenset({"app/api/other/route.ts"}))
        self.grant(scope)
        with self.assertRaisesRegex(Ineligible, "issue paths"):
            self.integrate("batch", candidate, replace(evidence, scope=scope))
        self.runbook.authorize(1, "held", [evidence.scope], 200, merger=5)
        squash = self.integrate("held", candidate, evidence)
        self.assertEqual(self.runbook.audit[-1],
                         (squash, self.base, self.git("rev-parse", f"{squash}^{{tree}}"),
                          evidence.check_run, evidence.review_id))

    def test_unauthorized_or_incomplete_evidence(self):
        candidate, evidence = self.candidate()
        self.grant(evidence.scope)
        for invalid in [
            replace(evidence, reviewer=99), replace(evidence, reviewer=5),
            replace(evidence, revoked=True), replace(evidence, reviewer=candidate.author),
            replace(evidence, reviewer=candidate.deliverer), replace(evidence, held_scope_approval=False),
            replace(evidence, successful_jobs=frozenset({"foundation"})),
            replace(evidence, merge=candidate.head),
            replace(evidence, merge=self.git("commit-tree", self.empty, "-p", self.base,
                                             "-p", candidate.head, "-m", "wrong tested tree")),
        ]:
            with self.subTest(evidence=invalid), self.assertRaises(Ineligible):
                self.integrate("batch", candidate, invalid)
        for invalid in [replace(candidate, pr=11), replace(candidate, head=self.base),
                        replace(candidate, target="main"), replace(candidate, high_risk=True)]:
            with self.subTest(candidate=invalid), self.assertRaises(Ineligible):
                self.integrate("batch", invalid, replace(evidence, candidate=invalid))
        self.assertEqual(self.git("rev-parse", REF), self.base)

    def test_sensitive_diff_and_live_risk(self):
        sensitive, evidence = self.candidate(path="AGENTS.md")
        flagged, flagged_ci = self.candidate(11)
        flagged = replace(flagged, high_risk=True)
        self.grant(evidence.scope, flagged_ci.scope)
        for candidate, ci in [(sensitive, evidence), (flagged, replace(flagged_ci, candidate=flagged))]:
            with self.assertRaises(Ineligible):
                self.integrate("batch", candidate, ci)

    def test_expiry_at_dispatch(self):
        candidate, evidence = self.candidate()
        self.grant(evidence.scope)
        with self.assertRaises(Ineligible):
            self.integrate("batch", candidate, evidence,
                                   before_update=lambda: setattr(self, "now", 200))
        with self.assertRaises(Ineligible):
            self.integrate("batch", candidate, evidence)
        self.assertEqual(self.git("rev-parse", REF), self.base)

    def test_revocation_and_batch_reuse(self):
        candidate, evidence = self.candidate()
        self.grant(evidence.scope)
        with self.assertRaises(Ineligible):
            self.runbook.revoke(2, "batch")
        self.runbook.revoke(1, "batch")
        with self.assertRaises(Ineligible):
            self.integrate("batch", candidate, evidence)
        with self.assertRaises(Ineligible):
            self.grant(evidence.scope)

    def test_authorization_bounds(self):
        candidate, evidence = self.candidate()
        scope = evidence.scope
        for issuer, entries, expiry in [
            (2, [scope], 200), (1, [], 200), (1, [scope, scope], 200),
            (1, [replace(scope, pr=n) for n in range(1, 7)], 200),
            (1, [scope], 100), (1, [scope], 86501),
            (1, [replace(scope, branch="main")], 200),
        ]:
            with self.subTest(issuer=issuer, entries=entries, expiry=expiry), self.assertRaises(Ineligible):
                self.runbook.authorize(issuer, "batch", entries, expiry, merger=5)
        self.grant(evidence.scope)
