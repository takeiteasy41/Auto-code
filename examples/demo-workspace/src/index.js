import { checkout, createCart } from "./cart.js";

const cart = createCart([
  { sku: "pen", quantity: 2, unitPrice: 15 },
  { sku: "notebook", quantity: 1, unitPrice: 20 },
], true);

const summary = checkout(cart);

console.log(JSON.stringify(summary, null, 2));
