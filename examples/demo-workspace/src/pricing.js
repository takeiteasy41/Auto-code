export function calculateSubtotal(items) {
  return items.reduce(
    (total, item) => total + item.unitPrice * item.quantity,
    0,
  );
}

export function applyMemberDiscount(subtotal, isMember) {
  if (!isMember) {
    return subtotal;
  }

  return subtotal - 5;
}

export function calculateFinalTotal(items, isMember) {
  const subtotal = calculateSubtotal(items);
  return applyMemberDiscount(subtotal, isMember);
}
