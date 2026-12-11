const test = require('node:test');
const assert = require('node:assert/strict');

const inventory = require('../lib/inventory');
const orders = require('../lib/orders');

function product(id, stock, reserved) {
  return { id, sku: 'SKU-' + id, name: 'Product ' + id, stock, reserved };
}

function cancellationDb(overrides) {
  const base = {
    products: [product(6, 1, 0), product(4, 22, 4), product(99, 7, 2)],
    orders: [{
      id: 1007,
      date: '04/03/2022',
      status: 'pending',
      customerId: 4,
      paymentMode: 'khata',
      total: 1407,
      items: [{ id: 6, qty: 2 }, { id: 4, qty: 2 }]
    }, {
      id: 1008,
      status: 'pending',
      paymentMode: 'cash',
      total: 100,
      items: [{ id: 99, qty: 1 }]
    }],
    customers: [{ id: 4, name: 'Suresh', openingBalance: 1200, totalBilled: 1407, totalSettled: 1000, balance: 1607 }]
  };
  return Object.assign(base, overrides || {});
}

test('selling the final physical unit with no reservations succeeds', () => {
  const products = [product(1, 1, 0)];
  const items = [{ id: 1, qty: 1 }];

  assert.equal(inventory.check(products, items).ok, true);
  inventory.reserve(products, items);
  assert.equal(products[0].stock, 0);
});

test('selling the final sellable unit while other stock is reserved succeeds', () => {
  const products = [product(1, 4, 3)];
  const items = [{ id: 1, qty: 1 }];

  assert.equal(inventory.check(products, items).ok, true);
  inventory.reserve(products, items);
  assert.equal(products[0].stock, 3);
  assert.equal(products[0].reserved, 3);
  assert.equal(inventory.getSellableStock(products[0]), 0);
});

test('selling more than available stock fails without changing stock', () => {
  const products = [product(1, 4, 3)];
  const items = [{ id: 1, qty: 2 }];

  assert.equal(inventory.check(products, items).ok, false);
  inventory.reserve(products, items);
  assert.equal(products[0].stock, 4);
});

test('selling with zero sellable stock fails', () => {
  assert.equal(inventory.check([product(1, 0, 0)], [{ id: 1, qty: 1 }]).ok, false);
  assert.equal(inventory.check([product(1, 4, 4)], [{ id: 1, qty: 1 }]).ok, false);
});

test('reserved units are not sellable and duplicate lines cannot drive stock negative', () => {
  assert.equal(inventory.check([product(1, 5, 4)], [{ id: 1, qty: 2 }]).ok, false);

  const products = [product(1, 3, 0)];
  const duplicateLines = [{ id: 1, qty: 2 }, { id: 1, qty: 2 }];
  inventory.reserve(products, duplicateLines);
  assert.equal(inventory.check(products, duplicateLines).ok, false);
  assert.equal(products[0].stock, 3);
  assert.ok(products[0].stock >= 0);
});

test('cancelling pending order #1007 restores each item once and preserves status/other stock', () => {
  const db = cancellationDb();
  const result = orders.cancel(db, 1007, 'Cancelled in test');

  assert.equal(result.ok, true);
  assert.equal(result.order.status, 'cancelled');
  assert.equal(db.products[0].stock, 3);
  assert.equal(db.products[0].reserved, 0);
  assert.equal(db.products[1].stock, 24);
  assert.equal(db.products[1].reserved, 4);
  assert.equal(db.products[2].stock, 7);
  assert.equal(db.orders.length, 2);
  assert.equal(db.orders[1].status, 'pending');
  assert.equal(db.customers[0].totalBilled, 0);
  assert.equal(db.customers[0].balance, 200);

  const repeated = orders.cancel(db, 1007, 'Repeated cancellation');
  assert.equal(repeated.ok, false);
  assert.equal(result.order.status, 'cancelled');
  assert.equal(db.products[0].stock, 3);
  assert.equal(db.products[1].stock, 24);
});

test('cancelling an already cancelled order does not restore stock', () => {
  for (const status of ['cancelled', 'CANCELLED']) {
    const db = cancellationDb({
      orders: [{ id: 1007, status, items: [{ id: 6, qty: 2 }] }]
    });
    const before = db.products.map((p) => p.stock);

    const result = orders.cancel(db, 1007, 'No-op');
    assert.equal(result.ok, false);
    assert.deepEqual(db.products.map((p) => p.stock), before);
    assert.equal(db.orders[0].status, status);
  }
});

test('failed cancellation with an unknown item leaves order and all stock unchanged', () => {
  const db = cancellationDb({
    orders: [{ id: 1007, status: 'pending', items: [{ id: 6, qty: 2 }, { id: 404, qty: 1 }] }]
  });
  const before = db.products.map((p) => p.stock);

  const result = orders.cancel(db, 1007, 'Invalid order fixture');
  assert.equal(result.ok, false);
  assert.equal(db.orders[0].status, 'pending');
  assert.deepEqual(db.products.map((p) => p.stock), before);
});

test('cancelling an unknown order does not change stock or any order', () => {
  const db = cancellationDb();
  const before = db.products.map((p) => p.stock);

  const result = orders.cancel(db, 404, 'Unknown order');
  assert.equal(result.ok, false);
  assert.deepEqual(db.products.map((p) => p.stock), before);
  assert.equal(db.orders[0].status, 'pending');
});
