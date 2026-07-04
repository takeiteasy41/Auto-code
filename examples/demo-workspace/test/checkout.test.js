import assert from "node:assert/strict";
import test from "node:test";
import { checkout, createCart } from "../src/cart.js";

test(
  "checkout multiplies unit price by quantity before applying member discount",
  () => {
    const cart = createCart([
      { sku: "pen", quantity: 2, unitPrice: 15 },
      { sku: "notebook", quantity: 1, unitPrice: 20 },
    ], true);

    const summary = checkout(cart);

    assert.equal(summary.itemCount, 3);
    assert.equal(summary.total, 45);
  },
);
