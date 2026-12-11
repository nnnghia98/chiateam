const test = require('node:test');
const assert = require('node:assert/strict');

const { createPaymentRepository } = require('./payments');

test('findActiveAccount prefers an active VietQR row over an earlier other provider', async () => {
  const rows = [
    {
      id: 1,
      label: 'old',
      provider: 'legacy',
      bank_bin: '970422',
      bank_name: 'Old Bank',
      account_number: '111111',
      account_name: 'OLD ACCOUNT',
      is_active: true,
      created_at: null,
      updated_at: null,
    },
    {
      id: 2,
      label: 'vietqr',
      provider: 'vietqr',
      bank_bin: '970423',
      bank_name: 'VietQR Bank',
      account_number: '222222',
      account_name: 'VIETQR ACCOUNT',
      is_active: true,
      created_at: null,
      updated_at: null,
    },
  ];
  const queries = [];
  const database = {
    async query(sql) {
      queries.push(sql);
      if (sql.includes('CREATE TABLE')) return { rows: [] };
      if (sql.includes('DO $payment_roles$')) return { rows: [] };
      if (sql.includes('SELECT')) {
        assert.match(
          sql,
          /ORDER BY CASE WHEN provider = 'vietqr' THEN 0 ELSE 1 END, id ASC/
        );
        return {
          rows: [...rows].sort((left, right) => {
            const rank = row => (row.provider === 'vietqr' ? 0 : 1);
            return rank(left) - rank(right) || left.id - right.id;
          }),
        };
      }
      throw new Error('Unexpected query');
    },
  };
  const repository = createPaymentRepository({ database });

  const account = await repository.findActiveAccount();

  assert.equal(
    queries.some(sql => sql.includes('SELECT')),
    true
  );
  assert.equal(account.id, 2);
  assert.equal(account.bankBin, '970423');
  assert.equal(account.accountNumber, '222222');
});
