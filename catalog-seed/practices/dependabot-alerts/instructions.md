Enable Dependabot alerts in the repository's security settings. GitHub also
enables the dependency graph when you turn on alerts. Security updates and
scheduled version updates are separate settings.

Shipshape checks only the [alert setting](https://docs.github.com/en/rest/repos/repos#check-if-vulnerability-alerts-are-enabled-for-a-repository)
with its existing read access to repository administration. It never fetches
individual alerts. A pass means alerts are enabled. It says nothing about the
number of vulnerable dependencies.

If the result is unknown, check the GitHub App's access to the repository
and retry the check.
