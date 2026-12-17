"""Offline policy exercise. All inputs are fixtures and refs are disposable."""
from dataclasses import dataclass
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
from threading import Lock

from development_merge import require

REPOSITORY = "franRappazzini/debro-app"
REF = "refs/heads/development"
CHECKS = {"foundation", "quality"}
SHA = re.compile(r"[0-9a-f]{40}")
RESERVED = re.compile(
    r"^(?:[.]github|[.]factory|mobile|docs/(?:brain|security|governance)|"
    r"scripts/security|tests/(?:ci|security)|db|infra)(?:/|$)"
    r"|^(?:AGENTS[.]md|docs/GITHUB_WORKFLOW[.]md|vercel[.]json|"
    r"package(?:-lock)?[.]json|development-governance-proposal[.]md)$",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class Scope:
    pr: int
    branch: str
    issue: int
    paths: frozenset[str]


@dataclass(frozen=True)
class Candidate:
    pr: int
    head: str
    author: int
    deliverer: int
    branch: str = "issue-100-held"
    repository: str = REPOSITORY
    target: str = "development"
    open: bool = True
    held: bool = True
    unresolved_threads: bool = False
    high_risk: bool = False


@dataclass(frozen=True)
class Evidence:
    candidate: Candidate
    reviewer: int
    held_scope_approval: bool
    base: str
    merge: str
    successful_jobs: frozenset[str]
    scope: Scope
    review_id: str = "fixture-review"
    check_run: str = "fixture-run"
    tests: tuple[str, ...] = ("fixture tests",)
    revoked: bool = False


class DryRun:
    def __init__(self, *, owner, reviewers, clock, trusted_evidence):
        self.directory = TemporaryDirectory(prefix="development-batch-")
        self.repo = Path(self.directory.name)
        self.git("init", "--bare", "--object-format=sha1")
        self.owner = owner
        self.reviewers = frozenset(reviewers)
        self.clock = clock
        self.trusted_evidence = trusted_evidence
        self.lock = Lock()
        self.grants = {}
        self.audit = []

    def git(self, *args, input=None):
        return subprocess.run(
            ["git", "--git-dir", str(self.repo), "-c", "user.name=Dry Run",
             "-c", "user.email=dry-run@example.invalid", *args],
            input=input, text=True, check=True, capture_output=True,
        ).stdout.rstrip("\n")

    def authorize(self, actor, batch, scopes, expires, *, merger, repository=REPOSITORY):
        with self.lock:
            now = self.clock()
            entries = {scope.pr: scope for scope in scopes}
            require(actor == self.owner and batch not in self.grants and repository == REPOSITORY,
                    "Invalid batch issuer, repository or reuse.")
            require(0 < len(entries) == len(scopes) <= 5 and now < expires <= now + 86400,
                    "Invalid batch size or lifetime.")
            require(all(scope.pr > 0 and scope.issue > 0 and scope.paths
                        and re.fullmatch(r"issue-[0-9]+-[a-z0-9-]+", scope.branch)
                        for scope in scopes), "Invalid batch scope.")
            self.grants[batch] = (expires, merger, entries)

    def revoke(self, actor, batch):
        with self.lock:
            require(actor == self.owner and batch in self.grants, "Invalid revocation.")
            expires, merger, _ = self.grants[batch]
            self.grants[batch] = (expires, merger, {})

    def tree(self, revision):
        entries = {}
        for record in self.git("ls-tree", "-rz", revision).split("\0"):
            if record:
                metadata, path = record.split("\t", 1)
                mode, _, oid = metadata.split()
                entries[path] = (mode, oid)
        return entries

    def verify_scope(self, scope, base, merge):
        before, after = self.tree(base), self.tree(merge)
        changed = {path for path in before.keys() | after.keys() if before.get(path) != after.get(path)}
        require(changed and changed <= scope.paths, "Delta exceeds the approved issue paths.")
        require(all(not RESERVED.search(path)
                    and all(mode == "100644" for mode, _ in (tree[path] for tree in (before, after)
                                                             if path in tree))
                    for path in changed), "A reserved path or file mode requires Owner review.")

    def integrate(self, batch, candidate, evidence_id, *, actor, before_update=lambda: None):
        with self.lock:
            expires, merger, entries = self.grants.get(batch, (0, None, {}))
            scope = entries.get(candidate.pr)
            require(actor == merger and self.clock() < expires and scope is not None
                    and next(iter(entries)) == candidate.pr,
                    "Missing, expired, revoked, consumed or out-of-order authorization.")
            require(candidate.repository == REPOSITORY and candidate.target == "development"
                    and candidate.branch == scope.branch and candidate.open and candidate.held
                    and not candidate.high_risk and not candidate.unresolved_threads,
                    "Live PR fixture is outside the authorized held scope.")
            evidence = self.trusted_evidence(evidence_id)
            require(evidence is not None and evidence.candidate == candidate and evidence.scope == scope
                    and evidence.held_scope_approval and not evidence.revoked
                    and evidence.review_id and evidence.tests and evidence.check_run
                    and evidence.reviewer in self.reviewers
                    and evidence.reviewer not in {candidate.author, candidate.deliverer, merger},
                    "Independent held-scope review is required.")
            base, merge = evidence.base, evidence.merge
            require(SHA.fullmatch(candidate.head) and SHA.fullmatch(base) and SHA.fullmatch(merge)
                    and evidence.successful_jobs == CHECKS, "Required CI evidence is incomplete.")
            require(self.git("rev-parse", REF) == base
                    and self.git("rev-list", "--parents", "-n", "1", merge).split()
                    == [merge, base, candidate.head], "CI revision is stale or has incorrect parents.")
            tree = self.git("rev-parse", f"{merge}^{{tree}}")
            require(tree == self.git("merge-tree", "--write-tree", base, candidate.head),
                    "CI tree differs from the Git merge result.")
            self.verify_scope(scope, base, merge)
            squash = self.git("commit-tree", tree, "-p", base, "-m", f"Dry-run PR {candidate.pr}")
            before_update()
            require(self.clock() < expires, "Authorization expired before integration.")
            # Git compares the expected old value while locking the destination ref.
            self.git("update-ref", REF, squash, base)
            del entries[candidate.pr]
            self.audit.append((squash, base, tree, evidence.check_run, evidence.review_id))
            return squash
