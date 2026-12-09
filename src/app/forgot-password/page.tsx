"use client";

import { FormEvent, useState } from "react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiRequestPasswordReset } from "@/lib/store/api-client";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [doneMessage, setDoneMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setDoneMessage(null);
    setLoading(true);
    try {
      const result = await apiRequestPasswordReset(email);
      setDoneMessage(result.message);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Не удалось отправить письмо"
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
            Восстановление пароля
          </h1>
          <p className="text-sm text-muted-foreground">
            Укажите email аккаунта. Если он есть в системе, мы отправим ссылку
            для создания нового пароля.
          </p>
        </div>

        {doneMessage ? (
          <div className="space-y-4">
            <p className="text-sm text-foreground" role="status">
              {doneMessage}
            </p>
            <p className="text-sm text-muted-foreground">
              <Link href="/login" className="underline-offset-4 hover:underline">
                Вернуться ко входу
              </Link>
            </p>
          </div>
        ) : (
          <form onSubmit={onSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="h-10 rounded-xl"
              />
            </div>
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
              {loading ? "Отправка…" : "Отправить ссылку"}
            </Button>
            <p className="text-sm text-muted-foreground">
              <Link href="/login" className="underline-offset-4 hover:underline">
                Назад ко входу
              </Link>
            </p>
          </form>
        )}
      </div>
    </main>
  );
}
