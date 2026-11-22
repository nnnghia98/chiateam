const { randomInt } = require('node:crypto');
const { paymentRepository, ORDER_STATUSES } = require('../routes/payments');
const { createPaymentProviders } = require('./payment-providers');
const { normalizeAccountNumber } = require('./payment-providers/common');

const REFERENCE_PATTERN = /^CT[0-9]{11}$/;
const MAX_AMOUNT = 999_999_999;
const PROVIDER_PRIORITY = ['sepay', 'pay2s', 'payos', 'vietqr'];

function createPaymentService({
  repository = paymentRepository,
  providers = createPaymentProviders(),
  now = () => new Date(),
  stopPercent = Number(process.env.PAYMENT_QUOTA_STOP_PERCENT || 80),
} = {}) {
  if (!repository || typeof repository.createOrder !== 'function') {
    throw new TypeError('Payment service requires a repository.');
  }

  const quotaStopPercent =
    Number.isInteger(stopPercent) && stopPercent > 0 && stopPercent <= 100
      ? stopPercent
      : 80;

  function invalid(code) {
    return { ok: false, code, statusCode: 400 };
  }

  function normalizeAmount(value) {
    const amount = Number(value);
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_AMOUNT) {
      return null;
    }
    return amount;
  }

  function normalizeText(value, limit) {
    if (value == null) return null;
    if (typeof value !== 'string') return undefined;
    const text = value.trim();
    if (!text) return null;
    if (text.length > limit) return undefined;
    return text;
  }

  function createReference() {
    const seconds = Math.floor(now().getTime() / 1000);
    const stamp = String(seconds).slice(-8);
    return `CT${stamp}${String(randomInt(0, 1000)).padStart(3, '0')}`;
  }

  function quotaRatio(account) {
    if (!account.quotaLimit) return 0;
    return account.quotaUsed / account.quotaLimit;
  }

  function isQuotaAvailable(account) {
    if (!account.quotaLimit) return true;
    return quotaRatio(account) * 100 < quotaStopPercent;
  }

  function selectAccount(accounts, requestedProvider) {
    const enabled = accounts.filter(
      account =>
        account.isActive &&
        providers.get(account.provider)?.enabled &&
        isQuotaAvailable(account) &&
        (!requestedProvider || account.provider === requestedProvider)
    );
    if (!enabled.length) return null;
    return enabled.sort((left, right) => {
      const priority =
        PROVIDER_PRIORITY.indexOf(left.provider) -
        PROVIDER_PRIORITY.indexOf(right.provider);
      if (priority !== 0) return priority;
      const ratio = quotaRatio(left) - quotaRatio(right);
      if (ratio !== 0) return ratio;
      return left.id - right.id;
    })[0];
  }

  async function createOrder(input = {}) {
    await repository.ensureTables();

    const amount = normalizeAmount(input.amount);
    if (!amount) return invalid('INVALID_AMOUNT');

    const description = normalizeText(input.description, 200);
    if (description === undefined) return invalid('INVALID_DESCRIPTION');

    const requestedProvider =
      input.provider == null ? null : String(input.provider).trim();
    if (requestedProvider && !PROVIDER_PRIORITY.includes(requestedProvider)) {
      return invalid('INVALID_PROVIDER');
    }

    const accounts = await repository.listAccounts();
    const account = selectAccount(accounts, requestedProvider);
    if (!account) {
      return {
        ok: false,
        code: 'NO_ELIGIBLE_PROVIDER',
        statusCode: 409,
      };
    }

    const metadata =
      input.metadata && typeof input.metadata === 'object'
        ? input.metadata
        : null;

    let lastError = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const reference = createReference();
      const order = {
        reference,
        provider: account.provider,
        accountId: account.id,
        amount,
        description,
        metadata,
      };
      try {
        const target = await providers.createTarget({
          order,
          account,
          description: description || reference,
        });
        const saved = await repository.createOrder({
          ...order,
          qrPayload: target.qrPayload ?? null,
          paymentLink: target.paymentLink ?? null,
        });
        return {
          ok: true,
          order: saved,
          target: {
            reference: saved.reference,
            amount: saved.amount,
            provider: saved.provider,
            qrPayload: saved.qrPayload,
            paymentLink: saved.paymentLink,
            bank: {
              bin: account.bankBin,
              name: account.bankName,
              accountNumber: account.accountNumber,
              accountName: account.accountName,
            },
          },
        };
      } catch (error) {
        lastError = error;
        if (error?.code !== '23505') throw error;
      }
    }

    throw lastError;
  }

  function normalizeBankName(value) {
    return String(value ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
  }

  function bankMatches(hint, account) {
    const normalizedHint = normalizeBankName(hint);
    if (!normalizedHint) return true;
    const candidates = [account.bankName, account.bankBin]
      .map(normalizeBankName)
      .filter(Boolean);
    return candidates.some(candidate => {
      if (candidate === normalizedHint) return true;
      if (candidate.length < 3 || normalizedHint.length < 3) return false;
      return (
        candidate.includes(normalizedHint) || normalizedHint.includes(candidate)
      );
    });
  }

  function selectReceivingAccount(accounts, transaction) {
    const number = normalizeAccountNumber(transaction.accountNumber);
    const byNumber = number
      ? accounts.filter(
          account => normalizeAccountNumber(account.accountNumber) === number
        )
      : [];
    if (!byNumber.length) return { account: null, issue: 'UNKNOWN_ACCOUNT' };

    const hint = transaction.bankHint;
    if (hint) {
      const byBank = byNumber.filter(account => bankMatches(hint, account));
      if (byBank.length === 1) return { account: byBank[0], issue: null };
      if (byBank.length > 1) {
        return { account: null, issue: 'ACCOUNT_AMBIGUOUS' };
      }
      if (byNumber.length === 1) {
        return { account: byNumber[0], issue: 'BANK_MISMATCH' };
      }
      return { account: null, issue: 'ACCOUNT_AMBIGUOUS' };
    }

    if (byNumber.length > 1) {
      return { account: null, issue: 'ACCOUNT_AMBIGUOUS' };
    }
    return { account: byNumber[0], issue: null };
  }

  function matchTransaction(
    transaction,
    { account, accountIssue, order, ambiguousReference },
    providerName
  ) {
    if (ambiguousReference) {
      return { status: 'review', reason: 'AMBIGUOUS_REFERENCE' };
    }
    if (!order) return { status: 'review', reason: 'UNKNOWN_REFERENCE' };
    if (order.provider !== providerName) {
      return { status: 'review', reason: 'PROVIDER_MISMATCH' };
    }
    if (accountIssue) return { status: 'review', reason: accountIssue };
    if (!account) return { status: 'review', reason: 'UNKNOWN_ACCOUNT' };

    const orderAccountMatches =
      order.accountId == null || order.accountId === account.id;
    if (!orderAccountMatches) {
      return { status: 'review', reason: 'ACCOUNT_MISMATCH' };
    }

    if (transaction.amount < order.amount) {
      return { status: 'review', reason: 'PARTIAL_PAYMENT' };
    }
    if (transaction.amount > order.amount) {
      return { status: 'review', reason: 'EXCESS_PAYMENT' };
    }

    if (order.status === 'paid') {
      return { status: 'review', reason: 'DUPLICATE_PAYMENT' };
    }
    if (order.status === 'review') {
      return { status: 'review', reason: 'ORDER_IN_REVIEW' };
    }
    if (order.status === 'cancelled' || order.status === 'expired') {
      return { status: 'review', reason: 'LATE_PAYMENT' };
    }
    if (order.status !== 'pending') {
      return { status: 'review', reason: 'ORDER_NOT_PAYABLE' };
    }

    return { status: 'applied', reason: null };
  }

  async function handleWebhook({ provider, headers, rawBody }) {
    await repository.ensureTables();

    const adapter = providers.get(provider);
    if (!adapter || !adapter.enabled) {
      return {
        ok: false,
        statusCode: 404,
        body: { success: false, message: 'Provider not configured' },
      };
    }

    let body;
    try {
      body = rawBody ? JSON.parse(rawBody) : null;
    } catch (_) {
      return {
        ok: false,
        statusCode: 400,
        body: { success: false, message: 'Invalid payload' },
      };
    }

    const verified = adapter.verify({ headers, rawBody, body });
    if (!verified.ok) {
      return {
        ok: false,
        statusCode: 401,
        body: { success: false, message: 'Unauthorized' },
      };
    }

    const parsed = adapter.parse({ body });
    if (!parsed.ok) {
      return {
        ok: false,
        statusCode: 400,
        body: { success: false, message: 'Invalid payload' },
      };
    }

    const accounts = await repository.listAccounts({ provider });
    const results = [];

    for (const transaction of parsed.transactions) {
      if (transaction.direction !== 'in') {
        results.push(
          await repository.applyEvent({
            provider,
            eventId: transaction.eventId,
            payload: transaction.raw,
            status: 'ignored',
            reason: 'NOT_INCOMING',
            amount: transaction.amount,
            accountNumber: transaction.accountNumber,
          })
        );
        continue;
      }

      const { account, issue } = selectReceivingAccount(accounts, transaction);

      let order = null;
      let ambiguousReference = false;
      if (transaction.references.length > 1) {
        ambiguousReference = true;
      } else if (transaction.references.length === 1) {
        const matches = await repository.findOrdersByReferences(
          transaction.references
        );
        if (matches.length > 1) ambiguousReference = true;
        else order = matches[0] ?? null;
      }

      const outcome = matchTransaction(
        transaction,
        { account, accountIssue: issue, order, ambiguousReference },
        provider
      );

      results.push(
        await repository.applyEvent({
          provider,
          eventId: transaction.eventId,
          payload: transaction.raw,
          status: outcome.status,
          reason: outcome.reason,
          amount: transaction.amount,
          accountNumber: transaction.accountNumber,
          accountId: account?.id ?? null,
          orderId: ambiguousReference ? null : (order?.id ?? null),
          paidTransactionId: transaction.transactionId,
          occurredAt: transaction.occurredAt
            ? new Date(transaction.occurredAt)
            : now(),
        })
      );
    }

    return {
      ok: true,
      statusCode: 200,
      body: {
        success: true,
        received: results.filter(result => !result.duplicate).length,
        duplicates: results.filter(result => result.duplicate).length,
      },
    };
  }

  async function resolveOrder(input = {}) {
    await repository.ensureTables();

    const reference = String(input.reference || '')
      .trim()
      .toUpperCase();
    if (!REFERENCE_PATTERN.test(reference)) return invalid('INVALID_REFERENCE');

    if (!['paid', 'cancelled'].includes(input.decision)) {
      return invalid('INVALID_DECISION');
    }
    const note = normalizeText(input.note, 500);
    if (note === undefined) return invalid('INVALID_NOTE');

    const order = await repository.resolveOrder({
      reference,
      decision: input.decision,
      note,
    });
    if (!order) {
      const existing = await repository.findOrderByReference(reference);
      if (!existing) {
        return { ok: false, code: 'ORDER_NOT_FOUND', statusCode: 404 };
      }
      if (input.decision === 'cancelled' && existing.status === 'paid') {
        return { ok: false, code: 'ORDER_ALREADY_PAID', statusCode: 409 };
      }
      return { ok: false, code: 'ORDER_NOT_RESOLVABLE', statusCode: 409 };
    }
    return { ok: true, order };
  }

  async function listOrders(input = {}) {
    await repository.ensureTables();
    const status = input.status == null ? null : String(input.status);
    if (status && !ORDER_STATUSES.includes(status)) {
      return invalid('INVALID_STATUS');
    }
    const needsReview =
      input.needsReview === true ||
      input.needsReview === 'true' ||
      input.reviewRequired === true ||
      input.reviewRequired === 'true';
    const limit = Math.min(Math.max(Number(input.limit) || 50, 1), 200);
    return {
      ok: true,
      orders: await repository.listOrders({ status, needsReview, limit }),
    };
  }

  async function listEvents(input = {}) {
    await repository.ensureTables();
    const status = input.status == null ? null : String(input.status);
    if (status && !['applied', 'review', 'ignored'].includes(status)) {
      return invalid('INVALID_STATUS');
    }
    const limit = Math.min(Math.max(Number(input.limit) || 50, 1), 200);
    return {
      ok: true,
      events: await repository.listEvents({ status, limit }),
    };
  }

  async function getOrder(reference) {
    await repository.ensureTables();
    const clean = String(reference || '')
      .trim()
      .toUpperCase();
    if (!REFERENCE_PATTERN.test(clean)) return invalid('INVALID_REFERENCE');
    const order = await repository.findOrderByReference(clean);
    if (!order) {
      return { ok: false, code: 'ORDER_NOT_FOUND', statusCode: 404 };
    }
    return { ok: true, order };
  }

  async function listAccounts() {
    await repository.ensureTables();
    return { ok: true, accounts: await repository.listAccounts() };
  }

  async function createAccount(input = {}) {
    await repository.ensureTables();

    const provider = String(input.provider || '').trim();
    if (!PROVIDER_PRIORITY.includes(provider)) {
      return invalid('INVALID_PROVIDER');
    }
    const bankBin = String(input.bankBin || '').trim();
    const accountNumber = String(input.accountNumber || '').trim();
    const accountName = String(input.accountName || '').trim();
    const bankName = normalizeText(input.bankName, 100);
    const label = normalizeText(input.label, 100);

    if (!/^\d{6}$/.test(bankBin)) return invalid('INVALID_BANK_BIN');
    if (!/^[A-Za-z0-9]{1,19}$/.test(accountNumber)) {
      return invalid('INVALID_ACCOUNT_NUMBER');
    }
    if (!accountName || accountName.length > 100) {
      return invalid('INVALID_ACCOUNT_NAME');
    }
    if (bankName === undefined || label === undefined) {
      return invalid('INVALID_ACCOUNT_TEXT');
    }

    let quotaLimit = null;
    if (input.quotaLimit != null && input.quotaLimit !== '') {
      const parsed = Number(input.quotaLimit);
      if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        return invalid('INVALID_QUOTA_LIMIT');
      }
      quotaLimit = parsed;
    }

    const account = await repository.createAccount({
      provider,
      label,
      bankBin,
      bankName,
      accountNumber,
      accountName,
      quotaLimit,
    });
    return { ok: true, account };
  }

  async function setAccountActive(id, isActive) {
    await repository.ensureTables();
    const accountId = Number(id);
    if (!Number.isSafeInteger(accountId) || accountId <= 0) {
      return invalid('INVALID_ID');
    }
    if (typeof isActive !== 'boolean') return invalid('INVALID_ACTIVE');
    const account = await repository.setAccountActive(accountId, isActive);
    if (!account) {
      return { ok: false, code: 'ACCOUNT_NOT_FOUND', statusCode: 404 };
    }
    return { ok: true, account };
  }

  async function providerStatus() {
    await repository.ensureTables();
    const accounts = await repository.listAccounts();
    const rows = PROVIDER_PRIORITY.map(name => {
      const adapter = providers.get(name);
      const providerAccounts = accounts
        .filter(account => account.provider === name)
        .map(account => {
          const ratio = quotaRatio(account);
          return {
            ...account,
            usagePercent: Math.round(ratio * 1000) / 10,
            quotaRemaining: account.quotaLimit
              ? Math.max(account.quotaLimit - account.quotaUsed, 0)
              : null,
            acceptsNewOrders:
              account.isActive &&
              Boolean(adapter?.enabled) &&
              isQuotaAvailable(account),
          };
        });
      return {
        provider: name,
        enabled: Boolean(adapter?.enabled),
        automatic: name !== 'vietqr',
        accounts: providerAccounts,
      };
    });

    const warnings = rows.flatMap(row =>
      row.accounts
        .filter(
          account =>
            account.quotaLimit && account.usagePercent >= quotaStopPercent
        )
        .map(account => ({
          provider: row.provider,
          accountId: account.id,
          usagePercent: account.usagePercent,
          quotaRemaining: account.quotaRemaining,
        }))
    );

    return {
      ok: true,
      stopPercent: quotaStopPercent,
      providers: rows,
      warnings,
    };
  }

  return {
    createOrder,
    handleWebhook,
    resolveOrder,
    listOrders,
    listEvents,
    getOrder,
    listAccounts,
    createAccount,
    setAccountActive,
    providerStatus,
  };
}

const defaultPaymentService = createPaymentService();

module.exports = { createPaymentService, defaultPaymentService };
