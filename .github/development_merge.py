"""Development CI integration gate, loaded from the checked base commit."""

import json
import os
import re
import subprocess


# Scope alone cannot decide whether a change is ordinary. The delivering agent
# must also attest to the exact reviewed head after applying the manual gates.
ROUTINE_PATH = re.compile(
    r"(?:"
    r"docs/evidence/(?:[\w.-]+/)*[\w.-]+\.(?:md|png|tsv|json)"
    r"|docs/(?:brand|design-system)/README\.md"
    r"|app/(?:globals\.css|not-found\.tsx)"
    r"|app/broker/(?:broker|discover|home|portfolio|preview)\.css"
    r"|app/broker/(?:active-navigation\.ts|back-button\.tsx|page-skeleton\.tsx|table-skeleton\.tsx)"
    r"|lib/design-system/specimen\.mts"
    r"|tests/(?:design-system|design-system-components|not-found-render|application-shell)\.test\.m?[jt]s"
    r")",
    re.ASCII,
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
    markers = [
        line for line in (pr["body"] or "").splitlines()
        if line.startswith(ATTESTATION)
    ]
    require(markers == [f"{ATTESTATION}{head}"], "Exact-head ordinary eligibility is absent.")
    require(
        pr["mergeable"] is True and pr["merge_commit_sha"] == merge,
        "Current GitHub test merge differs from the validated revision or is unavailable.",
    )


def validate_files(pages, count):
    require(isinstance(count, int) and 0 < count <= 3000, "Unknown or oversized PR diff.")
    files = [change for page in pages for change in page]
    require(len(files) == count, "Changed file inventory is incomplete.")
    for change in files:
        require(
            change["status"] in {"added", "modified", "removed", "renamed"},
            "Unrecognized file change requires manual classification.",
        )
        paths = [change["filename"]]
        if change["status"] == "renamed" or "previous_filename" in change:
            paths.append(change.get("previous_filename"))
        require(
            all(path and ROUTINE_PATH.fullmatch(path) for path in paths),
            "PR touches a path outside ordinary Development integration.",
        )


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
    files = api(f"{pull}/files?per_page=100", "--paginate", "--slurp")
    validate_files(files, pr["changed_files"])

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
