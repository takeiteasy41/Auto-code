import { calculateFinalTotal } from "./pricing.js";

export function createCart(items, isMember = false) {
  return {
    items,
    isMember,
  };
}

export function checkout(cart) {
  const itemCount = cart.items.reduce(
    (total, item) => total + item.quantity,
    0,
  );

  return {
    itemCount,
    total: calculateFinalTotal(cart.items, cart.isMember),
  };
}
