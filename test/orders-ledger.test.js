const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const orders = require('../lib/orders');
const ledger = require('../lib/ledger');
const store = require('../lib/store');
const dates = require('../lib/dates');

function order(id, date) {
  return { id, date, status: 'completed', customer: 'Walk-in', items: [] };
}

function meeraDb() {
  return {
    nextSettlementId: 505,
    customers: [{
      id: 1,
      name: 'Meera Joshi',
      openingBalance: 450,
      totalBilled: 1982.01,
      totalSettled: 1200,
      balance: 1232.01
    }],
    settlements: []
  };
}

function loadSettlementHandler() {
  const registered = {};
  const routePath = require.resolve('../routes/customers');
  const originalLoad = Module._load;
  const expressStub = {
    Router() {
      return {
        get() { return this; },
        post(path, handler) {
          registered[path] = handler;
          return this;
        }
      };
    }
  };

  delete require.cache[routePath];
  Module._load = function (request, parent, isMain) {
    if (request === 'express') return expressStub;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    require('../routes/customers');
  } finally {
    Module._load = originalLoad;
    delete require.cache[routePath];
  }
  return registered['/customers/:id/settle'];
}

function responseStub() {
  return {
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
}

test('order history is newest first by calendar date, not ID or date string', () => {
  const db = {
    orders: [
      order(9999, '31/12/2023'),
      order(1, '01/01/2024'),
      order(500, '15/02/2024')
    ]
  };

  assert.deepEqual(orders.list(db, {}).map((row) => row.id), [500, 1, 9999]);
});

test('date range includes both ISO-selected boundaries across month and year formats', () => {
  const db = {
    orders: [
      order(5, '31/12/2023'),
      order(1, '30/01/2024'),
      order(90, '31/01/2024'),
      order(2, '2024-02-01'),
      order(900, '02/02/2024')
    ]
  };

  assert.deepEqual(
    orders.list(db, { from: '2024-01-31', to: '2024-02-01' }).map((row) => row.id),
    [2, 90]
  );
  assert.deepEqual(
    orders.list(db, { from: '31/01/2024', to: '01/02/2024' }).map((row) => row.id),
    [2, 90]
  );
});

test('date range crosses the year boundary and accepts stored ISO dates', () => {
  const db = {
    orders: [
      order(10, '30/12/2023'),
      order(11, '31/12/2023'),
      order(12, '2024-01-01'),
      order(13, '02/01/2024')
    ]
  };

  assert.deepEqual(
    orders.list(db, { from: '2023-12-31', to: '2024-01-01' }).map((row) => row.id),
    [12, 11]
  );
});

test('invalid dates are rejected safely and sort after valid dates', () => {
  assert.equal(dates.toSortableKey('29/02/2024'), 20240229);
  assert.equal(dates.toSortableKey('29/02/2023'), null);
  assert.equal(dates.toSortableKey('2024-02-30'), null);
  assert.equal(dates.toSortableKey('not-a-date'), null);

  const db = {
    orders: [order(2, '31/02/2024'), order(1, '01/01/2024')]
  };
  assert.deepEqual(orders.list(db, {}).map((row) => row.id), [1, 2]);
  assert.deepEqual(orders.list(db, { from: '31/02/2024' }), []);
});

test('Meera Joshi settlement adds a string amount once and keeps balance correct', () => {
  const db = meeraDb();

  const result = ledger.recordSettlement(db, 1, '500', 'upi', 'Counter payment');
  const customerView = ledger.listCustomers(db)[0];

  assert.equal(result.ok, true);
  assert.equal(result.settlement.amount, 500);
  assert.equal(result.customer.totalSettled, 1700);
  assert.equal(result.customer.balance, 732.01);
  assert.equal(customerView.totalSettled, 1700);
  assert.equal(customerView.balance, 732.01);
  assert.equal(db.settlements.length, 1);
});

test('settlements reject invalid values without mutating the customer or journal', () => {
  const invalidAmounts = [undefined, null, '', '   ', 0, '0', -1, '-0.01', 'not-a-number', 'Infinity', NaN, Infinity, -Infinity, true, false, [], [1], {}];

  for (const amount of invalidAmounts) {
    const db = meeraDb();
    const originalCustomer = { ...db.customers[0] };
    const result = ledger.recordSettlement(db, 1, amount, 'upi', 'invalid fixture');

    assert.equal(result.ok, false, `expected rejection for ${String(amount)}`);
    assert.deepEqual(db.customers[0], originalCustomer);
    assert.equal(db.settlements.length, 0);
    assert.equal(db.nextSettlementId, 505);
  }
});

test('decimal settlement is rounded consistently in customer, balance, and journal', () => {
  const db = meeraDb();
  const result = ledger.recordSettlement(db, 1, '500.126', 'cash', 'decimal fixture');
  const totalDue = result.customer.openingBalance + result.customer.totalBilled;

  assert.equal(result.settlement.amount, 500.13);
  assert.equal(result.customer.totalSettled, 1700.13);
  assert.equal(result.customer.balance, 731.88);
  assert.equal(result.customer.balance, Math.round((totalDue - result.customer.totalSettled) * 100) / 100);
  assert.equal(db.settlements.length, 1);
});

test('customer settlement route rejects invalid input without writing and preserves success response', () => {
  const handler = loadSettlementHandler();
  const db = meeraDb();
  const originalRead = store.read;
  const originalWrite = store.write;
  const originalAppendAudit = store.appendAudit;
  let writes = 0;
  let audits = 0;

  store.read = () => db;
  store.write = () => { writes++; };
  store.appendAudit = () => { audits++; };
  try {
    const invalidResponse = responseStub();
    handler({ params: { id: '1' }, body: { amount: true } }, invalidResponse);

    assert.equal(invalidResponse.statusCode, 400);
    assert.deepEqual(invalidResponse.body, { error: 'Settlement amount must be greater than zero' });
    assert.equal(db.customers[0].totalSettled, 1200);
    assert.equal(db.settlements.length, 0);
    assert.equal(writes, 0);
    assert.equal(audits, 0);

    const successResponse = responseStub();
    handler({ params: { id: '1' }, body: { amount: '500.126', mode: 'cash', note: 'counter' } }, successResponse);

    assert.equal(successResponse.statusCode, 201);
    assert.equal(successResponse.body.settlement.amount, 500.13);
    assert.equal(successResponse.body.customer.totalSettled, 1700.13);
    assert.equal(successResponse.body.customer.balance, 731.88);
    assert.equal(writes, 1);
    assert.equal(audits, 1);
  } finally {
    store.read = originalRead;
    store.write = originalWrite;
    store.appendAudit = originalAppendAudit;
  }
});
