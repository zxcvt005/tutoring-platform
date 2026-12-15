"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EnterCabinetButton } from "@/components/admin/enter-cabinet-button";
import {
  apiAdminCreateUser,
  apiAdminPatchUser,
  apiAdminUsers,
} from "@/lib/store/api-client";
import { userAccountStatusLabel, userRoleLabel } from "@/lib/format";
import { useDemoStore } from "@/lib/store/demo-store";
import { cn } from "@/lib/utils";

type UserRole = "director" | "teacher" | "student" | "press" | "assistant";

type Row = {
  id: string;
  email: string;
  fullName: string;
  role: string;
  status: string;
};

const CABINET_TYPES: { role: UserRole; label: string }[] = [
  { role: "director", label: "Дирекция" },
  { role: "teacher", label: "Кафедра" },
  { role: "student", label: "Аудитория" },
  { role: "press", label: "Пресса" },
  { role: "assistant", label: "Ассистент" },
];

export default function DirekciyaUsersPage() {
  const { auth } = useDemoStore();
  const [users, setUsers] = useState<Row[]>([]);
  const [cabinetType, setCabinetType] = useState<UserRole>("teacher");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [role, setRole] = useState<UserRole>("teacher");

  const reload = useCallback(async () => {
    try {
      const data = await apiAdminUsers();
      setUsers(data.users);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Нет доступа");
    }
  }, []);

  useEffect(() => {
    if (auth?.role !== "director") return;
    let cancelled = false;
    void apiAdminUsers()
      .then((data) => {
        if (!cancelled) setUsers(data.users);
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          toast.error(e instanceof Error ? e.message : "Нет доступа");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [auth?.role]);

  const filteredUsers = useMemo(
    () => users.filter((u) => u.role === cabinetType),
    [users, cabinetType]
  );

  const counts = useMemo(() => {
    const map: Record<UserRole, number> = {
      director: 0,
      teacher: 0,
      student: 0,
      press: 0,
      assistant: 0,
    };
    for (const u of users) {
      if (u.role in map) map[u.role as UserRole] += 1;
    }
    return map;
  }, [users]);

  if (auth && auth.role !== "director") {
    return (
      <p className="text-sm text-muted-foreground">
        Управление пользователями доступно только дирекции.
      </p>
    );
  }

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    try {
      await apiAdminCreateUser({ email, password, fullName, role });
      toast.success("Пользователь создан");
      setEmail("");
      setPassword("");
      setFullName("");
      setCabinetType(role);
      await reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Ошибка");
    }
  }

  async function toggleStatus(u: Row) {
    const next = u.status === "active" ? "disabled" : "active";
    try {
      await apiAdminPatchUser(u.id, { status: next });
      toast.success(next === "active" ? "Включён" : "Отключён");
      await reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Ошибка");
    }
  }

  return (
    <div className="space-y-8">
      <PageHeader
        title="Доступ"
        description="Создание аккаунтов и управление доступом по типам кабинетов. Ученики также могут зарегистрироваться по приглашению; преподавателей приглашает дирекция из карточки профиля."
      />

      <form
        onSubmit={onCreate}
        className="grid max-w-xl gap-3 rounded-2xl border border-border/80 p-4"
      >
        <p className="text-sm font-medium">Новый аккаунт</p>
        <div className="space-y-1.5">
          <Label>ФИО</Label>
          <Input
            required
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label>Email</Label>
          <Input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label>Пароль (≥10, буквы и цифры)</Label>
          <Input
            type="password"
            required
            minLength={10}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label>Роль</Label>
          <Select
            value={role}
            onValueChange={(v) => {
              if (
                v === "director" ||
                v === "teacher" ||
                v === "student" ||
                v === "press" ||
                v === "assistant"
              ) {
                setRole(v);
              }
            }}
          >
            <SelectTrigger>
              <SelectValue>
                {(v) => userRoleLabel[v as UserRole] ?? "Роль"}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="director">Директор</SelectItem>
              <SelectItem value="teacher">Преподаватель</SelectItem>
              <SelectItem value="student">Ученик</SelectItem>
              <SelectItem value="press">Пресса</SelectItem>
              <SelectItem value="assistant">Ассистент</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button type="submit" className="w-fit rounded-xl">
          Создать
        </Button>
      </form>

      <div className="space-y-3">
        <div className="space-y-1">
          <p className="text-sm font-medium">Кабинеты</p>
          <p className="text-xs text-muted-foreground">
            Выберите тип кабинета, чтобы увидеть только связанные аккаунты.
          </p>
        </div>

        <Tabs
          value={cabinetType}
          onValueChange={(v) => {
            if (
              v === "director" ||
              v === "teacher" ||
              v === "student" ||
              v === "press" ||
              v === "assistant"
            ) {
              setCabinetType(v);
            }
          }}
        >
          <TabsList
            variant="line"
            className="flex h-auto w-full flex-wrap justify-start gap-1"
          >
            {CABINET_TYPES.map((item) => (
              <TabsTrigger
                key={item.role}
                value={item.role}
                className={cn("px-3 py-1.5")}
              >
                {item.label}
                <span className="ml-1 text-muted-foreground tabular-nums">
                  {counts[item.role]}
                </span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="py-2 pr-3 font-medium">Имя</th>
                <th className="py-2 pr-3 font-medium">Email</th>
                <th className="py-2 pr-3 font-medium">Роль</th>
                <th className="py-2 pr-3 font-medium">Статус</th>
                <th className="py-2 font-medium" />
              </tr>
            </thead>
            <tbody>
              {filteredUsers.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="py-8 text-center text-sm text-muted-foreground"
                  >
                    В этом типе кабинета пока нет аккаунтов.
                  </td>
                </tr>
              ) : (
                filteredUsers.map((u) => (
                  <tr key={u.id} className="border-b border-border/60">
                    <td className="py-2 pr-3">{u.fullName}</td>
                    <td className="py-2 pr-3">{u.email}</td>
                    <td className="py-2 pr-3">
                      {userRoleLabel[u.role as UserRole] ?? u.role}
                    </td>
                    <td className="py-2 pr-3">
                      {userAccountStatusLabel[u.status] ?? u.status}
                    </td>
                    <td className="py-2">
                      <div className="flex flex-wrap items-center gap-2">
                        {u.role === "teacher" ||
                        u.role === "student" ||
                        u.role === "press" ||
                        u.role === "assistant" ? (
                          <EnterCabinetButton userId={u.id} />
                        ) : null}
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="rounded-lg"
                          onClick={() => void toggleStatus(u)}
                          disabled={u.id === auth?.userId}
                        >
                          {u.status === "active" ? "Отключить" : "Включить"}
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
