"""Development CI integration gate, loaded from the checked base commit."""

import json
import os
import re
import subprocess


# These boundaries apply before the ordinary families below, including to renames.
MANUAL_PATH = re.compile(
    r"(?:[.]github|[.]factory|db|mobile|app/(?:api|auth)|lib/(?:auth|transactions|portfolio)"
    r"|docs/(?:brain|security|governance)|scripts/(?:security|auth-fixtures)"
    r"|tests/(?:ci|security|financial-regression))(?:/|$)"
    r"|app/broker/(?:account|investment|transfer|wallet)[^/.]*[.]"
    r"|app/broker/(?:[\w-]+/)*(?:route|layout|template|page|default|middleware|proxy)[.]"
    r"|app/broker/(?:portfolio-query|require-asset|verified-layout)[.]"
    r"|components/ui/(?:InvestmentTicket|BuySellSelector|buy-sell)[.]"
    r"|lib/data/(?:queries|portfolio|investment-history)[.]"
    r"|lib/market-data/(?:jupiter|coingecko)(?:/|-)|lib/market-data/(?:verified-|registry-review|rwa-|web-provider|web-server|server[.])"
    r"|tests/edgar/(?:postgres|refresh|snapshot-config|snapshot-api)[.]"
    r"|tests/(?:auth|broker-session|broker-shell-provider|mainnet|canary|external|transaction|"
    r"withdraw|transfer|funding|wallet|investment-(?:order|review|history|completion)|"
    r"settled-cost|jupiter-(?:managed|live|order|request|integration|optional)|portfolio-settlement)[.-]",
    re.IGNORECASE | re.ASCII,
)

SOURCE_PATH = re.compile(
    r"(?:components/(?:ui|shell)/(?:[\w-]+/)*[\w-]+"
    r"|app/(?:broker/(?:[\w-]+/)*[\w-]+|not-found|globals)"
    r"|lib/(?:design-system|i18n)/(?:[\w-]+/)*[\w-]+"
    r"|lib/data/(?:fundamentals|prices|refresh-loop|(?:read|display|presentation|catalog)-[\w-]+)"
    r"|lib/market-data/(?:contract|decimal-ratio|observation-cache|returns))"
    r"[.](?:tsx?|mts|css)",
    re.ASCII,
)
TEST_PATH = re.compile(
    r"(?:tests/(?:ui/|edgar/)?[\w-]+[.]test[.]m?[jt]s"
    r"|scripts/(?:check-[\w-]+-browser|(?:market|xstocks)-fixtures/[\w-]+)[.]mjs)",
    re.ASCII,
)
DOC_PATH = re.compile(
    r"(?:docs/(?:brand|design-system|evidence|guides|reference)/(?:[\w.-]+/)*[\w.-]+[.]md"
    r"|docs/(?:development-market|edgar|jupiter-market|jupiter-web|market-observation|portfolio)-[\w-]+[.]md)",
    re.ASCII,
)
DATA_PATH = re.compile(
    r"docs/evidence/(?:[\w.-]+/)*[\w.-]+[.](?:png|tsv|json)"
    r"|lib/market-data/issuer-classification[.]snapshot[.]json",
    re.ASCII,
)

# Look at both added and removed lines. These are routing signals for review,
# rather than a language parser or a proof of what arbitrary source will do.
SENSITIVE_SOURCE = re.compile(
    r"process\s*(?:[.]|\[\s*['\"])\s*env\b|import[.]meta[.]env\b"
    r"|[\x22\x27]use server[\x22\x27]|\bserver-only\b|/api/(?:auth|trading|portfolio)\b"
    r"|(?:^|[/'\"])(?:auth|transactions)/(?:[\w-]+/)*[\w-]+|@privy-io/|next/headers|node:child_process"
    r"|\b(?:authorization|bearer|credentials|cookies|set-cookie|api[_-]?key|client[_-]?secret"
    r"|verifyIdentity|usePrivy|WalletSession|sessionScope|privateKey|canConfirm|canaryEnabled"
    r"|sign(?:AndSend)?Transaction|submitTransaction|inputAtoms|minimumOutputAtoms|slippageBps"
    r"|executeSwap|reconcileSettlement|createSolanaRpc|dangerouslySetInnerHTML|serviceWorker|useMutation|mutationFn)\b"
    r"|\bmethod\s*:\s*['\"](?:POST|PUT|PATCH|DELETE)\b"
    r"|\b(?:fetch|sendBeacon|WebSocket|EventSource|XMLHttpRequest|eval|Function|require|import)\s*\(",
    re.IGNORECASE,
)
CLIENT_DIRECTIVE = re.compile(r"""^\s*['"]use client['"]\s*;?\s*$""", re.MULTILINE)
TEST_CONTROL = re.compile(
    r"\b(?:test|describe|it|suite|context|t)\s*[.]\s*(?:skip|only|todo)\b"
    r"|\b(?:skip|only|todo)\s*:|node:(?:child_process|vm)\b"
    r"|\b(?:(?:writeFile|appendFile|chmod|rm|rename|symlink|truncate|spawn)(?:Sync)?|exec(?:File)?(?:Sync)?)\b"
    r"|\bprocess\s*[.]\s*(?:exit|chdir|kill|env)\b|\bGITHUB_(?:OUTPUT|ENV|PATH|TOKEN)\b",
)

ATTESTATION = "Development auto-merge head: "


class Ineligible(Exception):
    """An expected refusal that should leave the pull request open."""


def gh_json(*args):
    return json.loads(subprocess.check_output(["gh", "api", *args], text=True))


def require(condition, reason):
    if not condition:
        raise Ineligible(reason)


def validate_pr(pr, repo, head, base, merge):
    require(pr["state"] == "open" and pr["draft"] is False, "PR is closed or draft.")
    require(
        pr["base"]["ref"] == "development"
        and pr["base"]["repo"]["full_name"] == repo
        and (pr["head"]["repo"] or {}).get("full_name") == repo
        and "dev3" not in pr["head"]["ref"].lower(),
        "PR source or target is outside Development integration.",
    )
    require(
        pr["head"]["sha"] == head and pr["base"]["sha"] == base,
        "PR head or base advanced after validation. Run CI on the current revision.",
    )
    labels = pr.get("labels")
    require(isinstance(labels, list) and all(isinstance(label.get("name"), str) for label in labels),
            "PR risk labels are unavailable.")
    require(not any(label["name"].casefold() == "risk:high" for label in labels),
            "High-risk label requires manual integration.")
    markers = [
        line for line in (pr["body"] or "").splitlines()
        if line.startswith(ATTESTATION)
    ]
    require(markers == [f"{ATTESTATION}{head}"], "Exact-head ordinary eligibility is absent.")
    require(
        pr["mergeable"] is True and pr["merge_commit_sha"] == merge,
        "Current GitHub test merge differs from the validated revision or is unavailable.",
    )


def path_family(path):
    require(
        isinstance(path, str) and all(re.fullmatch(r"[A-Za-z0-9_.-]+", part) and part not in {".", ".."}
                                     for part in path.split("/")),
        "Unknown path representation requires manual classification.",
    )
    require(not MANUAL_PATH.match(path), f"Sensitive path requires manual integration: {path}")
    for family, pattern in (("source", SOURCE_PATH), ("test", TEST_PATH), ("docs", DOC_PATH), ("data", DATA_PATH)):
        if pattern.fullmatch(path):
            return family
    raise Ineligible(f"Path is outside ordinary Development integration: {path}")


def changed_lines(change, family):
    counts = (change.get("additions"), change.get("deletions"))
    require(all(type(count) is int and count >= 0 for count in counts), "Change counts are unknown.")
    patch = change.get("patch")
    binary_evidence = family == "data" and change["filename"].endswith(".png")
    if patch is None and counts == (0, 0) and (binary_evidence or change["status"] == "renamed"):
        return [], []
    require(isinstance(patch, str) and patch.startswith("@@ "), "A complete text patch is required.")
    additions, deletions = [], []
    for line in patch.split("\n"):
        if line.startswith("+"):
            additions.append(line[1:])
        elif line.startswith("-"):
            deletions.append(line[1:])
        else:
            require(line.startswith((" ", "@@ ")) or line == r"\ No newline at end of file",
                    "A complete text patch is required.")
    require((len(additions), len(deletions)) == counts, "A complete text patch is required.")
    return additions, deletions


def validate_files(files, count, before, after):
    # GitHub's compare endpoint returns at most 300 changed files.
    require(type(count) is int and 0 < count <= 300 and isinstance(files, list) and len(files) == count,
            "Changed file inventory is incomplete or too large.")
    seen = set()
    for change in files:
        status = change["status"]
        require(status in {"added", "modified", "removed", "renamed"},
                "Unrecognized file change requires manual classification.")
        path = change.get("filename")
        family = path_family(path)
        old_path = path
        if status == "renamed":
            old_path = change.get("previous_filename")
            require(path_family(old_path) == family and old_path != path,
                    "Rename crosses ordinary file families.")
        else:
            require("previous_filename" not in change, "Ambiguous previous path.")
        paths = {old_path, path}
        require(paths.isdisjoint(seen), "Changed file inventory is ambiguous.")
        seen.update(paths)

        old, new = before.get(old_path), after.get(path)
        require((old is None) == (status == "added") and (new is None) == (status == "removed") and
                change.get("sha") == (new or old)[1], "Change does not match the validated trees.")
        if status == "renamed":
            require(path not in before and old_path not in after, "Rename does not match the validated trees.")
            if old != new:
                require(change.get("patch"), "Edited rename needs a complete text patch.")
        else:
            require(old != new, "Change does not match the validated trees.")
        require(all(entry[0] == "100644" for entry in (old, new) if entry is not None),
                "Non-regular or executable files require manual integration.")

        additions, deletions = changed_lines(change, family)
        if family == "source":
            boundary_change = CLIENT_DIRECTIVE.search("\n".join(deletions)) or (
                status != "added" and CLIENT_DIRECTIVE.search("\n".join(additions))
            )
            require(not boundary_change, f"Existing client boundary change needs manual review: {path}")
            require(not SENSITIVE_SOURCE.search("\n".join(additions + deletions)),
                    f"Possible privilege or financial behavior change needs manual review: {path}")
        if family == "test":
            require(status != "removed" and not TEST_CONTROL.search("\n".join(additions)),
                    f"Test removal or possible test-control change needs manual review: {path}")

    changed_paths = {path for path in before.keys() | after.keys() if before.get(path) != after.get(path)}
    require(seen == changed_paths, "Changed file inventory is inconsistent with the validated trees.")


def checked_tree(repo, sha, api):
    tree = api(f"repos/{repo}/git/trees/{sha}?recursive=1")
    require(tree.get("sha") == sha and tree.get("truncated") is False, "Validated tree inventory is incomplete.")
    leaves = [entry for entry in tree["tree"] if entry["type"] != "tree"]
    entries = {entry["path"]: (entry["mode"], entry["sha"]) for entry in leaves}
    require(len(entries) == len(leaves), "Validated tree inventory is ambiguous.")
    return entries


def integrate(repo, pr_number, head, base, merge, api=gh_json):
    for sha in (head, base, merge):
        require(re.fullmatch(r"[0-9a-f]{40}", sha), "Expected immutable revision is missing.")
    pull = f"repos/{repo}/pulls/{pr_number}"
    pr = api(pull)
    validate_pr(pr, repo, head, base, merge)

    commit = api(f"repos/{repo}/git/commits/{merge}")
    require(
        [parent["sha"] for parent in commit["parents"]] == [base, head],
        "Validated checkout is not the expected base and head merge.",
    )
    # The comparison is pinned to the tested base/tree, even when the live PR
    # changes while the requests below are in flight.
    comparison = api(f"repos/{repo}/compare/{base}...{merge}")
    require(comparison.get("merge_base_commit", {}).get("sha") == base, "Comparison did not use the tested base.")
    base_commit = api(f"repos/{repo}/git/commits/{base}")
    validate_files(comparison.get("files"), pr["changed_files"],
                   checked_tree(repo, base_commit["tree"]["sha"], api),
                   checked_tree(repo, commit["tree"]["sha"], api))

    # The merge job's shared concurrency lock covers these reads and the merge.
    # GitHub can independently advance the branch or edit the PR.
    branch = api(f"repos/{repo}/git/ref/heads/development")
    require(branch["object"]["sha"] == base, "Development advanced. Run CI on the new base.")
    current_pr = api(pull)
    validate_pr(current_pr, repo, head, base, merge)
    require(current_pr["changed_files"] == pr["changed_files"], "PR file inventory changed.")

    result = api(f"{pull}/merge", "--method", "PUT", "-f", f"sha={head}", "-f", "merge_method=squash")
    if result.get("merged") is not True:
        raise RuntimeError("GitHub declined the Development merge.")

    integrated_sha = result["sha"]
    merged = api(f"repos/{repo}/git/commits/{integrated_sha}")
    ancestry = api(f"repos/{repo}/compare/{integrated_sha}...development")
    if (
        [parent["sha"] for parent in merged["parents"]] != [base]
        or merged["tree"]["sha"] != commit["tree"]["sha"]
        or ancestry["status"] not in {"identical", "ahead"}
    ):
        raise RuntimeError(f"Merge {integrated_sha} differs from CI or target. Inspect immediately.")
    print(f"Verified Development merge at {integrated_sha}.")


if __name__ == "__main__":
    try:
        integrate(*(os.environ[key] for key in (
            "REPO", "PR_NUMBER", "EXPECTED_HEAD", "EXPECTED_BASE", "EXPECTED_MERGE"
        )))
    except Ineligible as error:
        print(f"::notice::{error}")
