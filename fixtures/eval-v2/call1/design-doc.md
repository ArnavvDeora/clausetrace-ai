# Auth and API performance design (v1, October)

## Tokens
The API issues JWT access tokens that expire after 900 seconds (15 minutes). Refresh tokens are valid for 7 days and are rotated on every use. A revoked refresh token is rejected by the auth service immediately. We chose short-lived access tokens so a leaked token is useful for minutes, not hours. Signing keys rotate monthly and both keys are accepted for one day after a rotation.

## Datastore
We store users, sessions and orders in Postgres. MongoDB was evaluated and rejected because orders need transactions across tables. Slow queries on the orders table must be fixed with indexes before any cache is added. The orders listing filters by user_id and sorts by created_at.

## Caching
Responses for the orders listing may be cached in Redis with a TTL of 300 seconds. Cache keys include the user id. The cache is invalidated when an order changes state.

## Infrastructure and release
The API runs on a single t3.medium EC2 instance behind Nginx. Errors are reported to Sentry and deploys run from GitHub Actions. Payments go through Razorpay; a 502 from the Razorpay webhook must be retried with backoff. Releases ship on Mondays; v2.4 is planned for the first Monday after the auth changes are reviewed. The p95 latency target for the orders listing is 500 milliseconds.
