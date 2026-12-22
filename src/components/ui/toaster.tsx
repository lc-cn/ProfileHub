"use client"

import { CircleAlert, CircleCheck } from "lucide-react"
import {
  Toast,
  ToastClose,
  ToastDescription,
  ToastProvider,
  ToastTitle,
  ToastViewport,
} from "@/components/ui/toast"
import { useToast } from "@/hooks/use-toast"
import { useI18n } from "@/i18n/context"

export function Toaster() {
  const { toasts } = useToast()
  const { t } = useI18n()

  return (
    <ToastProvider label={t("ui.notification")}>
      {toasts.map(function ({ id, title, description, action, variant, ...props }) {
        const failed = variant === "destructive"
        const Icon = failed ? CircleAlert : CircleCheck
        return (
          <Toast key={id} variant={variant} duration={failed ? 8000 : 4000} {...props}>
            <Icon className={failed ? "mt-0.5 size-5 shrink-0 text-danger" : "mt-0.5 size-5 shrink-0 text-success"} aria-hidden />
            <div className="grid min-w-0 flex-1 gap-0.5 break-words">
              {title && <ToastTitle>{title}</ToastTitle>}
              {description && (
                <ToastDescription>{description}</ToastDescription>
              )}
            </div>
            {action}
            <ToastClose aria-label={t("ui.close")} />
          </Toast>
        )
      })}
      <ToastViewport label={t("ui.notificationRegion")} />
    </ToastProvider>
  )
}
