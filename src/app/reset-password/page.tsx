"use client";

import { FormEvent, Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";

import { PasswordField } from "@/components/auth/password-field";
import { Button } from "@/components/ui/button";
import {
  apiConfirmPasswordReset,
  apiPasswordResetStatus,
} from "@/lib/store/api-client";

function ResetPasswordForm() {
  const search = useSearchParams();
  const token = search.get("token") ?? "";
  const [password, setPassword] = useState("");
  const [passwordConfirm, setPasswordConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [tokenValid, setTokenValid] = useState(false);
  const [checking, setChecking] = useState(true);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!token) {
        if (!cancelled) {
          setTokenValid(false);
          setStatusMessage("В ссылке нет токена восстановления.");
          setChecking(false);
        }
        return;
      }
      try {
        const status = await apiPasswordResetStatus(token);
        if (cancelled) return;
        setTokenValid(status.valid);
        setStatusMessage(status.message);
      } catch (err) {
        if (cancelled) return;
        setTokenValid(false);
        setStatusMessage(
          err instanceof Error
            ? err.message
            : "Не удалось проверить ссылку восстановления."
        );
      } finally {
        if (!cancelled) setChecking(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const result = await apiConfirmPasswordReset({
        token,
        password,
        passwordConfirm,
      });
      setSuccess(result.message);
      setTokenValid(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Не удалось сохранить пароль"
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="relative flex min-h-full flex-1 flex-col overflow-hidden bg-background">
      <div
        aria-hidden
        className="pointer-events-none absolute -top-24 -right-16 size-72 rounded-full surface-sky opacity-80 blur-2xl"
      />
      <div className="relative mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-8 px-6 py-16">
        <div className="space-y-2">
          <p className="text-xs font-semibold tracking-[0.16em] text-muted-foreground uppercase">
            Неодин
          </p>
          <h1 className="font-display text-3xl font-semibold tracking-tight">
            Новый пароль
          </h1>
          <p className="text-sm text-muted-foreground">
            Пароль: не менее 10 символов, буквы и цифры.
          </p>
        </div>

        {checking ? (
          <p className="text-sm text-muted-foreground">Проверка ссылки…</p>
        ) : success ? (
          <div className="space-y-4">
            <p className="text-sm text-foreground" role="status">
              {success}
            </p>
            <Link
              href="/login"
              className="inline-flex h-10 w-full items-center justify-center rounded-xl bg-primary text-sm font-medium text-primary-foreground"
            >
              Войти
            </Link>
          </div>
        ) : !tokenValid ? (
          <div className="space-y-4">
            <p className="text-sm text-destructive" role="alert">
              {statusMessage ?? "Ссылка недействительна."}
            </p>
            <p className="text-sm text-muted-foreground">
              <Link
                href="/forgot-password"
                className="underline-offset-4 hover:underline"
              >
                Запросить новую ссылку
              </Link>
              {" · "}
              <Link href="/login" className="underline-offset-4 hover:underline">
                Ко входу
              </Link>
            </p>
          </div>
        ) : (
          <form onSubmit={onSubmit} className="space-y-4">
            <PasswordField
              id="password"
              label="Новый пароль"
              value={password}
              onChange={setPassword}
              autoComplete="new-password"
            />
            <PasswordField
              id="passwordConfirm"
              label="Подтверждение пароля"
              value={passwordConfirm}
              onChange={setPasswordConfirm}
              autoComplete="new-password"
            />
            {error ? (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            ) : null}
            <Button
              type="submit"
              className="h-10 w-full rounded-xl"
              disabled={loading}
            >
              {loading ? "Сохранение…" : "Сохранить пароль"}
            </Button>
          </form>
        )}
      </div>
    </main>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense
      fallback={
        <p className="p-8 text-sm text-muted-foreground">Загрузка…</p>
      }
    >
      <ResetPasswordForm />
    </Suspense>
  );
}
