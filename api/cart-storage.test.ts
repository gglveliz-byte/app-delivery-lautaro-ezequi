import { describe, expect, it } from "vitest";
import { cartStorageKey, parseStoredCart, readCart, writeCart, type StoredCartItem } from "../src/lib/cartStorage";

function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
    snapshot: () => Object.fromEntries(data.entries()),
  };
}

const item = (productId: number, overrides: Partial<StoredCartItem> = {}): StoredCartItem => ({
  productId, commerceId: 10, name: `Producto ${productId}`, price: "10.00", quantity: 1, ...overrides,
});

describe("carrito separado por cuenta (localStorage)", () => {
  it("usa claves distintas para invitado y para cada cliente", () => {
    expect(cartStorageKey(null)).toBe("cart:v2:guest");
    expect(cartStorageKey(undefined)).toBe("cart:v2:guest");
    expect(cartStorageKey(5)).toBe("cart:v2:customer:5");
    expect(cartStorageKey(6)).toBe("cart:v2:customer:6");
    expect(cartStorageKey(5)).not.toBe(cartStorageKey(6));
  });

  it("el carrito de un cliente no se mezcla con el de otro ni con el de invitado", () => {
    const storage = fakeStorage();
    writeCart(storage, 5, [item(1, { quantity: 2 })]);
    writeCart(storage, 6, [item(2)]);
    writeCart(storage, null, [item(3)]);

    expect(readCart(storage, 5).map((i) => i.productId)).toEqual([1]);
    expect(readCart(storage, 6).map((i) => i.productId)).toEqual([2]);
    expect(readCart(storage, null).map((i) => i.productId)).toEqual([3]);

    // Vaciar el carrito de un cliente no afecta a los demás.
    writeCart(storage, 5, []);
    expect(readCart(storage, 5)).toEqual([]);
    expect(readCart(storage, 6)).toHaveLength(1);
    expect(readCart(storage, null)).toHaveLength(1);
    expect(storage.snapshot()).not.toHaveProperty("cart");
  });

  it("migra el carrito legado 'cart' únicamente al invitado y nunca a una cuenta", () => {
    const legacy = JSON.stringify([item(9)]);
    const guestStorage = fakeStorage({ cart: legacy });
    expect(readCart(guestStorage, null).map((i) => i.productId)).toEqual([9]);
    expect(guestStorage.getItem("cart:v2:guest")).toContain("Producto 9");
    expect(guestStorage.getItem("cart")).toBeNull();

    const customerStorage = fakeStorage({ cart: legacy });
    expect(readCart(customerStorage, 42)).toEqual([]);
    expect(customerStorage.getItem("cart:v2:customer:42")).toBeNull();
    expect(customerStorage.getItem("cart")).toBe(legacy);
  });

  it("ignora carritos corruptos o ítems inválidos", () => {
    expect(parseStoredCart(null)).toEqual([]);
    expect(parseStoredCart("no-es-json")).toEqual([]);
    expect(parseStoredCart('{"productId":1}')).toEqual([]);
    const mixed = JSON.stringify([
      item(1),
      { productId: "2", commerceId: 1, name: "x", price: "1.00", quantity: 1 },
      { ...item(3), quantity: 0 },
      { ...item(4), quantity: -1 },
      { productId: 5, commerceId: 1, name: "sin precio", price: 5, quantity: 1 },
    ]);
    expect(parseStoredCart(mixed).map((i) => i.productId)).toEqual([1]);
  });
});
