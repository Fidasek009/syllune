# Chrome publishing setup

This document covers console setup for keyless Chrome publishing through GitHub OIDC federation. The workflows in [`.github/workflows/cd.yml`](../.github/workflows/cd.yml) and [`store-check.yml`](../.github/workflows/store-check.yml) own the workflow behaviour. [releasing.md](releasing.md) describes the release flow. You only configure access here; this setup submits nothing. Never create a service-account key.

> Prerequisite. Before you publish, you apply the step-3 condition to the existing Google Cloud provider. The subject must use the `syllune` repository; a different repository name causes Google to reject authentication. We could not verify the live condition from the dev environment because we have no Google credentials there. After you update the condition, you run the GET-only Store check before you release. You keep the existing service-account and pool resource IDs.

## 1. Draft store item

Open the [Chrome Developer Dashboard](https://chrome.google.com/webstore/devconsole). If the dashboard prompts you, you finish registration. You click Add new item. You upload the Chrome ZIP that the agent prepared. You leave the item as a draft. You do not click Submit for review. See [Google's upload instructions](https://developer.chrome.com/docs/webstore/publish).

You copy the Item ID. Under Publisher, you open Settings and you copy the Publisher ID. In GitHub, you open Settings, then Secrets and variables, then Actions, then Variables. You add the Item ID as `CHROME_EXTENSION_ID`; you add the Publisher ID as `CHROME_PUBLISHER_ID`.

## 2. Service account (no key)

In [Google Cloud Console](https://console.cloud.google.com/), you open the publishing project. Under APIs and Services, you open Library. You enable:

- Chrome Web Store API (`chromewebstore.googleapis.com`)
- Identity and Access Management API (`iam.googleapis.com`)
- Cloud Resource Manager API (`cloudresourcemanager.googleapis.com`)
- IAM Service Account Credentials API (`iamcredentials.googleapis.com`)
- Security Token Service API (`sts.googleapis.com`)

Under IAM and Admin, you open Service Accounts. You create `read-aloud-publisher` or you open the existing publishing account. You grant no broad project roles. You copy its email address. You authorize that email address in the Account section of the Chrome Developer Dashboard. You add the email address as the GitHub variable `CHROME_SERVICE_ACCOUNT_EMAIL`.

## 3. GitHub identity provider

Under IAM and Admin, you open Workload Identity Federation. You click Create pool.

1. You name the pool `read-aloud-github`. You keep the pool enabled.
2. You add an OIDC provider. You name the provider `github`. You set the issuer to `https://token.actions.githubusercontent.com`. You select Default audience.
3. You set the attribute mappings: `google.subject`←`assertion.sub`; `attribute.repository_id`←`assertion.repository_id`; `attribute.repository_owner_id`←`assertion.repository_owner_id`; `attribute.ref`←`assertion.ref`; `attribute.event_name`←`assertion.event_name`; and `attribute.job_workflow_ref`←`assertion.job_workflow_ref`.
4. You set the attribute condition. You paste this text exactly.

```text
attribute.repository_id == '1438871817' &&
attribute.repository_owner_id == '102549834' &&
google.subject == 'repo:Fidasek009@102549834/syllune@1438871817:environment:stores' &&
attribute.job_workflow_ref == 'Fidasek009/syllune/.github/workflows/cd.yml@' + attribute.ref &&
((attribute.event_name == 'workflow_dispatch' && attribute.ref == 'refs/heads/main') ||
 (attribute.event_name == 'push' && attribute.ref.startsWith('refs/tags/v')))
```

You read the numeric IDs from GitHub for this repository and owner. The IDs prevent someone from reusing a deleted repository name or account name. This repository reports `use_immutable_subject: true` with the subject prefix `repo:Fidasek009@102549834/syllune@1438871817`; GitHub rejects the older subject that uses names only. See the [GitHub documentation on immutable subject claims](https://docs.github.com/en/actions/reference/security/oidc#immutable-subject-claims). Only the reusable CD workflow in the `stores` environment can authenticate. The workflow runs through a manual check on the main branch or through a version-tag push. The release workflow enforces stable SemVer. See [releasing.md](releasing.md).

## 4. Grant impersonation to the pool identity

You open the pool. You click Grant access. You click Grant access using Service Account impersonation. You select the publishing service account. You restrict the grant to this attribute and value.

```text
Attribute: attribute.repository_id
Value:     1438871817
```

This grant gives the Workload Identity User role (`roles/iam.workloadIdentityUser`) on that service account only. You do not grant the whole pool; you do not grant the project Owner or Editor role; you do not grant a key. If a dialog asks you for a principal explicitly, you enter the following text.

```text
principalSet://iam.googleapis.com/projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/read-aloud-github/attribute.repository_id/1438871817
```

`PROJECT_NUMBER` is the numeric project number on the pool page, not the textual project ID.

## 5. Provider identifier in GitHub

You open the details for the `github` provider. You copy its full resource name. You add that name as the variable `CHROME_WORKLOAD_IDENTITY_PROVIDER`. You do not add an `https://` prefix; you do not add a `//iam.googleapis.com/` prefix.

```text
projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/read-aloud-github/providers/github
```

Chrome uses exactly four repository variables. The variables are `CHROME_EXTENSION_ID`, `CHROME_PUBLISHER_ID`, `CHROME_SERVICE_ACCOUNT_EMAIL`, and `CHROME_WORKLOAD_IDENTITY_PROVIDER`. You do not create Chrome environment secrets. You never create `CHROME_SERVICE_ACCOUNT_CLIENT_EMAIL` or `CHROME_SERVICE_ACCOUNT_PRIVATE_KEY`; the workflow no longer reads those two variables.

## 6. GitHub environment

You create an environment named stores in Settings, then Environments. You permit the branch `main`; you permit tags that match `v*`. You leave required reviewers off. You leave wait timers off so releases run unattended. You protect `main` with repository rules. You protect release-tag creation with repository rules. Only trusted changes then run publishing.

You allow several minutes for IAM to propagate. You add variables and no workflow runs. You validate only when someone asks you to validate. You validate only after workflow changes reach `main`. You open Actions. You open Store check. You click Run workflow. You select `main` as the branch. You select chrome as the target. The check authenticates and it uploads nothing. Prior passes prove only that credentials and the item work. Prior passes do not prove publication; prior passes do not prove approval. On 2026-11-05, [Store check attempt 3](https://github.com/Fidasek009/syllune/actions/runs/42102496965/attempts/3) passed CI, federated token generation, and WXT's Chrome authentication check; no extension was uploaded or submitted, so that run verifies credentials and item access, not live publication or store approval. The GitHub values were verified on 2026-11-13; the live Google Cloud condition could not be inspected or updated from that environment because Google Cloud credentials were unavailable, so run the GET-only Store check after any policy update before releasing.

If you ever created a service-account key for this integration, you delete that key in the Keys tab of the account. After you confirm that the old GitHub secret is unused, you remove that secret from GitHub. You revoke nothing when you only delete the local JSON file.
