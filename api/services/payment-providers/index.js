const { createSepayProvider } = require('./sepay');
const { createPay2sProvider } = require('./pay2s');
const { createPayosProvider } = require('./payos');
const { createVietQrPayload } = require('./vietqr');

const PROVIDER_NAMES = ['vietqr', 'sepay', 'pay2s', 'payos'];

function createPaymentProviders({ env = process.env, fetchImpl } = {}) {
  const providers = new Map();

  providers.set('vietqr', {
    name: 'vietqr',
    enabled: true,
    supportsLink: false,
  });
  providers.set(
    'sepay',
    createSepayProvider({
      apiKey: env.SEPAY_WEBHOOK_API_KEY || '',
      signatureSecret: env.SEPAY_WEBHOOK_SECRET || '',
    })
  );
  providers.set(
    'pay2s',
    createPay2sProvider({ token: env.PAY2S_WEBHOOK_TOKEN || '' })
  );
  providers.set(
    'payos',
    createPayosProvider({
      clientId: env.PAYOS_CLIENT_ID || '',
      apiKey: env.PAYOS_API_KEY || '',
      checksumKey: env.PAYOS_CHECKSUM_KEY || '',
      returnUrl: env.PAYMENT_RETURN_URL || '',
      cancelUrl: env.PAYMENT_CANCEL_URL || '',
      descriptionLimit: Number(env.PAYOS_DESCRIPTION_LIMIT || 9),
      fetchImpl,
    })
  );

  function get(name) {
    return providers.get(name) || null;
  }

  function list() {
    return PROVIDER_NAMES.map(name => providers.get(name));
  }

  async function createTarget({ order, account, description }) {
    if (!account) throw new Error('PAYMENT_ACCOUNT_REQUIRED');

    const provider = get(order.provider);
    if (provider?.supportsLink) {
      return provider.createPaymentLink({ order, account, description });
    }

    return {
      qrPayload: createVietQrPayload({
        bankBin: account.bankBin,
        accountNumber: account.accountNumber,
        accountName: account.accountName,
        amount: order.amount,
        transferNote: order.reference,
      }),
      paymentLink: null,
    };
  }

  return { get, list, createTarget, names: PROVIDER_NAMES };
}

module.exports = { createPaymentProviders, PROVIDER_NAMES };
