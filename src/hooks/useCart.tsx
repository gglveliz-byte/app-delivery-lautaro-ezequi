import { createContext, useContext, useState, useCallback, useEffect, type ReactNode } from "react";
import { lineTotalCents } from "@contracts/money";
import { useCustomerSession } from "./useCustomerSession";
import { readCart, writeCart } from "@/lib/cartStorage";

export interface CartItem {
  productId: number;
  commerceId: number;
  name: string;
  price: string;
  quantity: number;
  image: string;
  commerceName: string;
  unitType?: string;
}

interface CartContextType {
  items: CartItem[];
  addItem: (item: Omit<CartItem, "quantity"> & { quantity?: number }) => void;
  removeItem: (productId: number) => void;
  updateQuantity: (productId: number, quantity: number) => void;
  clearCart: () => void;
  totalItems: number;
  subtotal: number;
  getItemsByCommerce: () => Record<number, { commerceName: string; items: CartItem[] }>;
}

const CartContext = createContext<CartContextType | null>(null);

export function CartProvider({ children }: { children: ReactNode }) {
  // El carrito se guarda por cuenta: cada cliente (y el invitado) tiene su propia clave de localStorage.
  const { customer } = useCustomerSession();
  const customerId = customer?.id ?? null;
  const [items, setItems] = useState<CartItem[]>(() => {
    if (typeof localStorage === "undefined") return [];
    return readCart(localStorage, null) as CartItem[];
  });

  useEffect(() => {
    if (typeof localStorage === "undefined") return;
    setItems(readCart(localStorage, customerId) as CartItem[]);
  }, [customerId]);

  const persist = useCallback(
    (next: CartItem[]) => {
      if (typeof localStorage !== "undefined") writeCart(localStorage, customerId, next);
    },
    [customerId]
  );

  const addItem = useCallback(
    (item: Omit<CartItem, "quantity"> & { quantity?: number }) => {
      setItems((prev) => {
        const existing = prev.find((i) => i.productId === item.productId);
        let newItems: CartItem[];
        const qtyToAdd = item.quantity || 1;
        if (existing) {
          newItems = prev.map((i) =>
            i.productId === item.productId ? { ...i, quantity: i.quantity + qtyToAdd } : i
          );
        } else {
          newItems = [...prev, { ...item, quantity: qtyToAdd }];
        }
        persist(newItems);
        return newItems;
      });
    },
    [persist]
  );

  const removeItem = useCallback(
    (productId: number) => {
      setItems((prev) => {
        const newItems = prev.filter((i) => i.productId !== productId);
        persist(newItems);
        return newItems;
      });
    },
    [persist]
  );

  const updateQuantity = useCallback(
    (productId: number, quantity: number) => {
      if (quantity <= 0) {
        removeItem(productId);
        return;
      }
      setItems((prev) => {
        const newItems = prev.map((i) =>
          i.productId === productId ? { ...i, quantity } : i
        );
        persist(newItems);
        return newItems;
      });
    },
    [persist, removeItem]
  );

  const clearCart = useCallback(() => {
    setItems([]);
    persist([]);
  }, [persist]);

  const totalItems = items.reduce((sum, i) => sum + i.quantity, 0);
  const subtotal = items.reduce((sum, i) => sum + lineTotalCents(i.price, i.quantity), 0) / 100;

  const getItemsByCommerce = useCallback(() => {
    const grouped: Record<number, { commerceName: string; items: CartItem[] }> = {};
    for (const item of items) {
      if (!grouped[item.commerceId]) {
        grouped[item.commerceId] = { commerceName: item.commerceName, items: [] };
      }
      grouped[item.commerceId].items.push(item);
    }
    return grouped;
  }, [items]);

  return (
    <CartContext.Provider
      value={{ items, addItem, removeItem, updateQuantity, clearCart, totalItems, subtotal, getItemsByCommerce }}
    >
      {children}
    </CartContext.Provider>
  );
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error("useCart must be used within CartProvider");
  return ctx;
}
