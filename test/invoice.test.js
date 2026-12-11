const test = require('node:test');
const assert = require('node:assert/strict');

const config = require('../config');
const invoice = require('../lib/invoice');
const pricing = require('../lib/pricing');

function item(id, name, price, qty, hsn) {
  // Persisted order lines omit gstRate; null models that missing value in memory.
  return { id, name, sku: name, price, qty, hsn, gstRate: null };
}

const cases = [
  {
    id: 1001,
    items: [
      item(8, 'Assam CTC Masala Chai 250g', 140, 2, '0902'),
      item(2, 'Unpolished Toor Dal 1kg', 165, 2, '0713')
    ],
    coupon: '',
    historicalInvoice: {
      subtotal: 610, discount: 0, tax: 109.8, cgst: 54.9, sgst: 54.9, total: 719.8,
      rates: [18, 18], lineTaxes: [50.4, 59.4]
    }
  },
  {
    id: 1002,
    items: [
      item(1, 'Indrayani Basmati Rice 5kg', 640, 1, '1006'),
      item(4, 'Cold-Pressed Sunflower Oil 1L', 190, 2, '1512')
    ],
    coupon: 'SAVE10',
    historicalInvoice: {
      subtotal: 1020, discount: 120.36, tax: 183.6, cgst: 91.8, sgst: 91.8, total: 1083.24,
      rates: [18, 18], lineTaxes: [115.2, 68.4]
    }
  },
  {
    id: 1004,
    items: [
      item(5, 'Cold-Pressed Groundnut Oil 5L', 1120, 2, '1508')
    ],
    coupon: 'SAVE10',
    historicalInvoice: {
      subtotal: 2240, discount: 264.32, tax: 403.2, cgst: 201.6, sgst: 201.6, total: 2378.88,
      rates: [18], lineTaxes: [403.2]
    }
  },
  {
    id: 1008,
    items: [
      item(8, 'Assam CTC Masala Chai 250g', 140, 1, '0902'),
      item(12, 'Kokum Sherbet Concentrate 750ml', 180, 2, '2106')
    ],
    coupon: '',
    historicalInvoice: {
      subtotal: 500, discount: 0, tax: 90, cgst: 45, sgst: 45, total: 590,
      rates: [18, 18], lineTaxes: [25.2, 64.8]
    }
  }
];

function round2(value) {
  return Math.round((Number(value) + 1e-9) * 100) / 100;
}

// Reference-only reconstruction of the pre-fix lib/invoice.js calculation.
// It deliberately is not used by the fixed implementation or regression tests.
function preFixInvoiceFigures(order) {
  let subtotal = 0;
  let tax = 0;
  const rows = order.items.map((line) => {
    const gross = line.price * line.qty;
    const rate = line.gstRate ? line.gstRate / 100 : config.tax.defaultRate;
    const lineTax = gross * rate;
    subtotal += gross;
    tax += lineTax;
    return {
      gstPercent: Math.round(rate * 100),
      lineTax: round2(lineTax)
    };
  });

  let discount = 0;
  const coupon = config.coupons[order.coupon];
  if (coupon) {
    discount = coupon.type === 'percent'
      ? (subtotal + tax) * coupon.value / 100
      : coupon.value;
  }

  return {
    subtotal: round2(subtotal),
    discount: round2(discount),
    tax: round2(tax),
    cgst: round2(tax / 2),
    sgst: round2(tax - round2(tax / 2)),
    total: round2(subtotal + tax - discount),
    rates: rows.map((row) => row.gstPercent),
    lineTaxes: rows.map((row) => row.lineTax)
  };
}

for (const c of cases) {
  test(`CURRENT BEHAVIOUR: PRE-FIX #${c.id} historical invoice calculation`, () => {
    const historicalOrder = { items: c.items, coupon: c.coupon };
    assert.deepEqual(preFixInvoiceFigures(historicalOrder), c.historicalInvoice);
  });
}

for (const c of cases) {
  test(`FIXED REGRESSION: #${c.id} invoice matches checkout`, () => {
    const checkout = pricing.computeTotals(c.items, c.coupon);
    const figures = invoice.computeInvoiceFigures({ items: c.items, coupon: c.coupon });

    assert.deepEqual(
      {
        subtotal: figures.subtotal,
        discount: figures.discount,
        tax: figures.tax,
        cgst: figures.cgst,
        sgst: figures.sgst,
        total: figures.total
      },
      {
        subtotal: checkout.subtotal,
        discount: checkout.discount,
        tax: checkout.tax,
        cgst: checkout.cgst,
        sgst: checkout.sgst,
        total: checkout.total
      }
    );
    assert.deepEqual(
      figures.rows.map((row) => ({
        gstPercent: row.gstPercent,
        lineTax: row.lineTax
      })),
      checkout.lines.map((line) => ({
        gstPercent: line.gstPercent,
        lineTax: line.tax
      }))
    );
  });
}
