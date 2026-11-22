# Bank-transfer payments

VietQR bank-transfer payments for match fees, with optional automatic
confirmation from SePay, Pay2S or payOS webhooks. Orders, webhook events and
account quotas live in PostgreSQL; this API is the only writer.

## How it works

1. An admin creates an order with `POST /api/payment-orders` (amount in VND).
   The API picks an eligible receiving account, assigns one provider and
   returns a VietQR payload (or a payOS checkout link).
2. The payer scans the QR or opens the link. The transfer note is the order
   reference (`CT` plus 11 digits), for example `CT26011112345`.
3. The provider posts a webhook to `/webhooks/payments/<provider>`. The API
   verifies the provider's authentication, stores the bank transaction and
   matches it to an order by reference.
4. Only an exact match (reference, amount and receiving account) marks the
   order paid. Duplicates, partial or excess amounts, unknown references,
   late payments and provider mismatches go to manual review.
5. `POST /api/payment-orders/<reference>/resolve` lets an admin settle or
   cancel a reviewed order after checking the bank statement.

Manual `vietqr` orders have no webhook. They stay `pending` until an admin
resolves them.

## Provider authentication

| Provider | Authentication                             | Endpoint                   |
| -------- | ------------------------------------------ | -------------------------- |
| SePay    | HMAC-SHA256 or API Key                     | `/webhooks/payments/sepay` |
| Pay2S    | Bearer token                               | `/webhooks/payments/pay2s` |
| payOS    | HMAC-SHA256 over the webhook `data` fields | `/webhooks/payments/payos` |

- SePay HMAC: `X-SePay-Signature: sha256=<hmac>` and `X-SePay-Timestamp`.
  The API recomputes HMAC-SHA256 of `<timestamp>.<raw body>` and rejects
  timestamps older than five minutes. Set `SEPAY_WEBHOOK_SECRET`.
- SePay API Key: `Authorization: Apikey <key>`. Set `SEPAY_WEBHOOK_API_KEY`.
- Pay2S: `Authorization: Bearer <token>`. Set `PAY2S_WEBHOOK_TOKEN`.
- payOS: `signature` is HMAC-SHA256 of the alphabetically sorted `data`
  fields joined as `key=value&`. Set `PAYOS_CHECKSUM_KEY`. Only the signed
  `data.code === "00"` counts as a successful payment; the unsigned outer
  `code` and `success` are ignored.

payOS payment links use `https://api-merchant.payos.vn/v2/payment-requests`.
The create-link response is accepted only when its `orderCode`, `amount`, `bin`
and `accountNumber` equal the assigned order and account and its top-level
`signature` verifies. Otherwise order creation fails with
`PAYOS_TARGET_MISMATCH` or `PAYOS_TARGET_UNVERIFIED` and nothing is saved, so a
QR for another bank account can never be shown. The account row must therefore
use the BIN and account number payOS reports for the payment channel — for a
bank account not linked through payOS, that is the virtual account payOS
issues. payOS limits the description to 9 characters for unlinked accounts;
`PAYOS_DESCRIPTION_LIMIT` defaults to 9 and can be raised to 25 only for a
linked account.

Successful replies are HTTP 200 with `{"success": true}` for all three
providers, which is what SePay and Pay2S require before they stop retrying.
Failed storage returns 500. SePay retries non-2xx only when "retry on non-2xx"
is enabled in its webhook settings; with retries off, use the reconciliation
step below. payOS retries failed webhook deliveries for a limited period.

## Matching rules

An incoming transfer is applied only when all of these hold:

- the description or payment code contains exactly one order reference, and it
  is delimited by non-alphanumeric characters (`CT12345678901`, not the first
  11 digits of a longer number);
- the amount equals the order amount;
- the receiving account number and bank identity match the account assigned to
  the order;
- the order is still `pending`;
- the provider that delivered the webhook is the order's provider.

Everything else is stored with its reason in `payment_events`. When the event
can be tied to an order, the order is flagged with `review_required = true` and
`review_reason` is set to one of:

`UNKNOWN_REFERENCE`, `AMBIGUOUS_REFERENCE`, `UNKNOWN_ACCOUNT`,
`ACCOUNT_AMBIGUOUS`, `ACCOUNT_MISMATCH`, `BANK_MISMATCH`,
`PROVIDER_MISMATCH`, `PARTIAL_PAYMENT`, `EXCESS_PAYMENT`,
`DUPLICATE_PAYMENT`, `DUPLICATE_TRANSACTION`, `ORDER_IN_REVIEW`,
`ORDER_ALREADY_SETTLED`, `LATE_PAYMENT`, `ORDER_NOT_PAYABLE`.

A flagged order keeps its terminal status: a paid or cancelled order is never
moved back to `review` by a later webhook. The flag is what the admin reviews.
`POST /api/payment-orders/<reference>/resolve` with `decision: "paid"` clears
the flag on a paid order after the duplicate is checked or refunded.

## Idempotency and races

`payment_events` has a primary key of `(provider, event_id)`, so a repeated
webhook is recorded once and acknowledged without touching the order.

`payment_orders` has a partial unique index on
`(provider, paid_transaction_id)`, so one bank transaction cannot settle two
orders. Settlement first checks that no other order already owns the
transaction and only updates an order that is still `pending`. If two
deliveries still race into the index, the insert and quota update are rolled
back and the event is retried once as a review record with reason
`DUPLICATE_TRANSACTION`; the webhook still returns 200, so the provider does
not retry forever. Quota is counted once per stored event.

## Provider routing and quota

`yarn init-db` creates the tables. Add accounts with
`POST /api/payment-accounts`:

```json
{
  "provider": "sepay",
  "label": "MB main",
  "bankBin": "970422",
  "bankName": "MB Bank",
  "accountNumber": "0123456789",
  "accountName": "NGUYEN VAN A",
  "quotaLimit": 50
}
```

Routing prefers automatic providers in the order SePay, Pay2S, payOS, then
manual `vietqr`. Connect a bank account to only one provider: when two
providers watch the same account, both webhooks record the same transfer and
the second one is flagged `DUPLICATE_PAYMENT` for manual review.

Incoming transactions are matched by account number plus the bank/gateway name
reported by the provider. If two active accounts share an account number, the
bank name decides; when it cannot, the payment is flagged `ACCOUNT_AMBIGUOUS`.
Do not reuse an account number across providers or banks unless you intend that
review.

An account stops receiving new orders when its usage reaches
`PAYMENT_QUOTA_STOP_PERCENT` (default 80) of `quotaLimit`. Existing orders keep
working; their QR codes are never reissued or switched.

`GET /api/payment-providers` shows each account's usage, remaining quota and
whether it accepts new orders, plus a `warnings` list for accounts at or above
the threshold. Usage resets when the calendar month changes. Counters count
inbound webhook transactions recorded for the account, so they approximate the
provider's transaction quota rather than replacing the provider dashboard.

## Endpoints

Public, provider-authenticated:

- `POST /webhooks/payments/sepay`
- `POST /webhooks/payments/pay2s`
- `POST /webhooks/payments/payos`

Admin (`x-internal-api-auth` and `x-admin-role: admin`):

- `GET /api/payment-orders?status=review&limit=50`
- `GET /api/payment-orders?needsReview=true&limit=50` — every order flagged for
  review, including paid or cancelled orders that received a late transfer
- `POST /api/payment-orders` — `{ amount, description?, provider?, metadata? }`
- `GET /api/payment-orders/<reference>`
- `POST /api/payment-orders/<reference>/resolve` — `{ decision: "paid" | "cancelled", note? }`
- `GET /api/payment-events?status=review&limit=50` — stored webhook events with
  their reference, reason, amount and receiving account; unmatched events have
  `reference: null`, so they can still be reconciled
- `GET /api/payment-accounts`, `POST /api/payment-accounts`
- `POST /api/payment-accounts/<id>/active` — `{ active: true | false }`
- `GET /api/payment-providers`

All order responses contain the reference, amount, provider, assigned bank
account, `qrPayload` and `paymentLink`. Render `qrPayload` as a QR code in the
admin panel or bot; the API does not create images.

## Reconciliation

Webhook delivery can fail after the money has moved. When that happens:

1. Find the transaction in the provider dashboard.
2. Check the transfer note and amount against the order.
3. Resolve the order with `decision: "paid"` and a note naming the provider
   transaction.

Automatic reconciliation (fetching missed transactions from provider APIs) is
not implemented. The manual flow above covers it without extra provider
credentials.

## Settings

| Variable                     | Purpose                                    |
| ---------------------------- | ------------------------------------------ |
| `PAYMENT_QUOTA_STOP_PERCENT` | Stop assigning orders at this quota share  |
| `SEPAY_WEBHOOK_API_KEY`      | SePay API Key webhook authentication       |
| `SEPAY_WEBHOOK_SECRET`       | SePay HMAC-SHA256 webhook secret           |
| `PAY2S_WEBHOOK_TOKEN`        | Pay2S bearer token                         |
| `PAYOS_CLIENT_ID`            | payOS client ID for payment links          |
| `PAYOS_API_KEY`              | payOS API key for payment links            |
| `PAYOS_CHECKSUM_KEY`         | payOS webhook signature and link signature |
| `PAYOS_DESCRIPTION_LIMIT`    | payOS description length, default `9`      |
| `PAYMENT_RETURN_URL`         | payOS redirect after payment               |
| `PAYMENT_CANCEL_URL`         | payOS redirect after cancellation          |

A provider is disabled until its settings are present. Secrets are read from
the environment only and never logged or returned.

## Verification status

- Unit tests cover VietQR payloads, all three provider verifiers and parsers,
  payOS link response validation, reference boundaries, order creation, quota
  routing, bank-aware account matching, ambiguity handling, idempotency,
  duplicate transactions, terminal-status preservation, review listing and the
  HTTP routes.
- The schema and persistence rules have been executed against PostgreSQL 16:
  `PAYMENT_TEST_DATABASE_URL=postgres://… node --test api/services/payment-postgres.test.js`
  covers exact payment, replay, partial payment, two simultaneous payments, a
  second transfer after payment, a reused transaction ID under concurrency and
  a bigint event amount above the int4 range. The test is skipped when the
  variable is unset and truncates payment tables, so point it at a dedicated
  test database.
- No provider account is connected yet, so no live webhook, payment link or
  bank transfer has been tested. SePay and Pay2S payload shapes come from their
  published docs; payOS link creation is written to the published API contract
  but has not been called against a real account.
- Only transaction webhooks are accepted. SePay Bank Hub account-link events
  (for example `BANK_ACCOUNT_LINKED`) use a different payload and belong on a
  separate endpoint.

Before enabling a provider: create the account row, register the webhook URL in
the provider dashboard, send the provider's test event, and confirm an exact
payment settles once while a repeated delivery does not.
