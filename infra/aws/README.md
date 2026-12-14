# Passport Unlock on AWS

CloudFront serves static assets from a private S3 bucket and forwards page and API requests to a Lambda function URL protected by origin access control. A separate private Lambda checks visas on the existing Monday schedule and writes to the private data bucket. GitHub Actions deploys code to the two functions.

## First deployment

1. Deploy the stack in the target account. Use `us-east-1` to keep the stack and the future CloudFront certificate in the same region. The first stack uses a CloudFront hostname with indexing disabled, and the schedule starts disabled.

   ```sh
   aws cloudformation deploy --region us-east-1 --stack-name passportunlock \
     --template-file infra/aws/stack.yml --capabilities CAPABILITY_IAM
   ```

   If the account already has a GitHub OIDC provider, add `--parameter-overrides ExistingGitHubOidcProviderArn=<provider-arn>`. If deploying from another repository, set `GitHubRepository`, `GitHubOwnerId`, and `GitHubRepositoryId` and enable immutable OIDC subjects for that repository. The trust policy matches the repository and owner's immutable GitHub IDs and its `master` branch.

2. The workflow uses the production IAM role by default. When creating a replacement stack, read the stack outputs and set the repository variable `AWS_DEPLOY_ROLE_ARN` to `GitHubDeploymentRoleArn`. If using a different stack name or region, also set `AWS_STACK_NAME` or `AWS_REGION`. Run **Deploy to AWS** from `master` or push the code to that branch. Its smoke checks use CloudFront directly.

3. Verify the AWS visa check before changing the live schedule. Use `SyncFunctionName` from the stack outputs.

   ```sh
   aws lambda invoke --region us-east-1 --function-name <sync-function-name> \
     --cli-read-timeout 900 --cli-binary-format raw-in-base64-out \
     --payload '{"dryRun":true}' /tmp/passportunlock-dry-run.json
   ```

   A successful dry run returns `outcome: checked` and the report's S3 key. Inspect that report. Then invoke the function with `{}` to publish the first active snapshot. Verify the snapshot date on the AWS site and check the comparison, a destination, a trip, and its sitemap.

## Switch production traffic

1. Issue an ACM certificate in `us-east-1` for `passportunlock.com` and `www.passportunlock.com`. Update the stack with `SiteDomain=passportunlock.com`, `CertificateArn=<certificate-arn>`, and the production `AnalyticsId` if configured. Keep the schedule disabled at this point.
2. Verify HTTPS and the site before changing DNS. Replace `<distribution-domain>` with the stack's `DistributionDomain` output.

   ```sh
   curl -fsS --connect-to "passportunlock.com:443:<distribution-domain>:443" \
     https://passportunlock.com/sitemap.xml
   ```

3. Point the apex and `www` at CloudFront and verify both publicly. For a Route 53 delegation, verify the replacement zone's website, certificate-validation, and owner-verification records before changing nameservers at the registrar.
4. Enable the AWS schedule by updating the stack with `ScheduleEnabled=true` and retaining the other parameters. GitHub Actions handles code deployments.
5. If the switch fails, restore the previous DNS records and disable the AWS schedule while restoring the previous production deployment.

## Data in S3

- `visa-data/checks/` stores the validation result for each attempt.
- `visa-data/snapshots/` stores immutable snapshots with their date and content hash in the key.
- `visa-data/current.json` names the active snapshot and its predecessor. The app uses the bundled baseline while this pointer is absent.

A successful refresh atomically switches the pointer and invalidates CloudFront. An identical candidate leaves the pointer in place. To roll back only the data, restore a good version of the pointer in the versioned bucket and create a fresh CloudFront invalidation for `/*`.
