export interface Toast {
  id: number;
  message: string;
  type: "error" | "success" | "info";
}

export interface ToastContainerProps {
  toasts: Toast[];
}

const TYPE_LABEL: Record<Toast["type"], string> = {
  error: "Error",
  success: "Success",
  info: "Info",
};

export function ToastContainer({ toasts }: ToastContainerProps) {
  return (
    <div className="toast-container" aria-live="polite" aria-label="Notifications">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={`toast toast-${toast.type}`}
          role="alert"
          aria-label={`${TYPE_LABEL[toast.type]}: ${toast.message}`}
        >
          <span className="toast-icon">
            {toast.type === "success" ? "✅" : toast.type === "error" ? "⚠️" : "ℹ️"}
          </span>
          {toast.message}
        </div>
      ))}
    </div>
  );
}