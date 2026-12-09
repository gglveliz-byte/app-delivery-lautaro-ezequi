import { useAndroidBackDismiss } from "@/hooks/useAndroidBack";
import { AlertTriangle, Trash2 } from "lucide-react";

interface DeleteConfirmModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
  productName: string;
  deleting?: boolean;
  error?: string | null;
}

export default function DeleteConfirmModal({
  isOpen,
  onClose,
  onConfirm,
  productName,
  deleting = false,
  error = null,
}: DeleteConfirmModalProps) {
  useAndroidBackDismiss(isOpen, () => { if (!deleting) onClose(); });
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-3">
      <div role="alertdialog" aria-modal="true" aria-labelledby="delete-product-title" aria-describedby="delete-product-description" className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-4 shadow-xl sm:p-5">
        <div className="mb-2 grid size-9 place-items-center rounded-lg bg-red-50 text-red-800">
          <AlertTriangle className="size-4" />
        </div>
        
        <h3 id="delete-product-title" className="mb-1 text-base leading-tight font-bold text-slate-900">
          ¿Eliminar producto?
        </h3>
        
        <p id="delete-product-description" className="mb-3 text-sm leading-relaxed break-words text-slate-600">
          Vas a eliminar <span className="font-semibold text-slate-700">"{productName}"</span>. Esta acción no se puede deshacer.
        </p>

        {error && (
          <div role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-800">
            {error}
          </div>
        )}

        <div className="flex gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={deleting}
            className="min-h-11 flex-1 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-emerald-700 disabled:opacity-60"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={deleting}
            className="flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-lg bg-red-700 text-xs font-bold text-white hover:bg-red-800 focus-visible:outline-2 focus-visible:outline-red-700 disabled:opacity-60"
          >
            {deleting ? (
              <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
            ) : (
              <>
                <Trash2 className="w-3.5 h-3.5" />
                Eliminar
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
