import { useNavigate } from "react-router";
import { MessageCircle } from "lucide-react";

export default function ChatBubble({ orderId, role = "customer" }: { orderId: number; role?: "customer" | "driver" }) {
  const navigate = useNavigate();
  const path = role === "driver" ? `/driver/chat/${orderId}` : `/chat/${orderId}`;

  return (
    <button
      type="button"
      onClick={() => navigate(path)}
      className="mx-4 mt-3 mb-6 flex min-h-11 items-center justify-center gap-2 self-stretch rounded-xl bg-[#2E7D32] px-4 font-semibold text-white hover:bg-[#1B5E20] active:scale-[0.98] transition-all"
    >
      <MessageCircle className="size-5" aria-hidden />
      Chat del pedido
    </button>
  );
}
