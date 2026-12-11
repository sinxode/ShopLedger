var config = require('../config');

function find(products, id) {
  for (var i = 0; i < products.length; i++) {
    if (products[i].id == id) return products[i];
  }
  return null;
}

exports.find = find;

// Vikram (2021-06): sellable stock excludes units held for wholesale quotes
function getSellableStock(product) {
  if (!product) return 0;
  var reserved = Number(product.reserved || 0);
  return Math.max(0, Number(product.stock || 0) - reserved);
}

exports.getSellableStock = getSellableStock;

// returns {ok: true} or {ok: false, msg: '...'}
exports.check = function (products, items) {
  var requests = [];

  for (var i = 0; i < items.length; i++) {
    var p = find(products, items[i].id);
    if (!p) return { ok: false, msg: 'Unknown product ' + items[i].id };

    var qty = Number(items[i].qty);
    var stock = Number(p.stock || 0);
    var reserved = Number(p.reserved || 0);
    if (!Number.isInteger(qty) || qty < 1) {
      return { ok: false, msg: 'Invalid quantity for ' + p.name };
    }
    if (!Number.isFinite(stock) || stock < 0 || !Number.isFinite(reserved) || reserved < 0) {
      return { ok: false, msg: 'Invalid stock quantities for ' + p.name };
    }

    var sellable = getSellableStock(p);
    var request = null;
    for (var j = 0; j < requests.length; j++) {
      if (requests[j].product === p) {
        request = requests[j];
        break;
      }
    }
    if (!request) {
      request = { product: p, qty: 0 };
      requests.push(request);
    }
    request.qty += qty;

    if (request.qty > sellable) {
      return {
        ok: false,
        msg: p.name + ' is out of stock (' + sellable + ' sellable available)'
      };
    }
  }
  return { ok: true };
};

// Deducts committed order quantities from physical stock
exports.reserve = function (products, items) {
  var stock = exports.check(products, items);
  if (!stock.ok) return stock;

  for (var i = 0; i < items.length; i++) {
    var p = find(products, items[i].id);
    if (p) {
      p.stock = Number(p.stock || 0) - Number(items[i].qty);
    }
  }
};

// Restores physical units consumed by a committed order. Validate every line
// before changing any product so cancellation cannot partially restore stock.
exports.restore = function (products, items) {
  var changes = [];
  var lines = items || [];

  for (var i = 0; i < lines.length; i++) {
    var p = find(products, lines[i].id);
    if (!p) return { ok: false, msg: 'Unknown product ' + lines[i].id };

    var qty = Number(lines[i].qty);
    var stock = Number(p.stock || 0);
    if (!Number.isInteger(qty) || qty < 1) {
      return { ok: false, msg: 'Invalid quantity for ' + p.name };
    }
    if (!Number.isFinite(stock) || stock < 0) {
      return { ok: false, msg: 'Invalid stock quantity for ' + p.name };
    }

    var change = null;
    for (var j = 0; j < changes.length; j++) {
      if (changes[j].product === p) {
        change = changes[j];
        break;
      }
    }
    if (!change) {
      change = { product: p, stock: stock };
      changes.push(change);
    }
    change.stock += qty;
    if (!Number.isFinite(change.stock)) {
      return { ok: false, msg: 'Invalid restored stock quantity for ' + p.name };
    }
  }

  for (var k = 0; k < changes.length; k++) {
    changes[k].product.stock = changes[k].stock;
  }
  return { ok: true };
};

// Releases held units back to inventory
exports.release = function (products, items) {
  for (var i = 0; i < items.length; i++) {
    var p = find(products, items[i].productId);
    if (!p) continue;
    p.reserved = Math.max(0, (p.reserved || 0) - Number(items[i].qty));
  }
};

exports.summarize = function (products) {
  var totalSkus = products.length;
  var outOfStockCount = 0;
  var lowStockCount = 0;
  var totalValuation = 0;

  for (var i = 0; i < products.length; i++) {
    var p = products[i];
    var sellable = getSellableStock(p);
    var reorder = p.reorderLevel || config.inventory.defaultReorderLevel;

    totalValuation += Number(p.stock || 0) * Number(p.price || 0);
    if (sellable === 0) {
      outOfStockCount++;
    } else if (sellable <= reorder) {
      lowStockCount++;
    }
  }

  return {
    totalSkus: totalSkus,
    outOfStockCount: outOfStockCount,
    lowStockCount: lowStockCount,
    totalValuation: Math.round(totalValuation * 100) / 100
  };
};
