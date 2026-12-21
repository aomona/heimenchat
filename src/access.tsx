import { useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  startAuthentication,
  startRegistration,
  browserSupportsWebAuthn,
} from "@simplewebauthn/browser";
import { AudioLines, Fingerprint, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardHeader, CardContent, CardTitle } from "@/components/ui/card";
import "./style.css";

async function post(action: string, body: unknown) {
  const res = await fetch("/api/auth/" + action, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}
export function Access({ register = false }: { register?: boolean }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <main className="grid min-h-dvh place-items-center px-5 bg-[radial-gradient(var(--muted)_1px,transparent_1px)] bg-size-[24px_24px]">
      <section className="w-full max-w-sm space-y-6">
        <div className="flex items-center justify-center gap-2 text-xl font-bold">
          <AudioLines />
          heimenchat
        </div>
        <Card className="p-3 py-7 shadow-xl">
          <CardHeader>
            <CardTitle className="text-xl">
              {register ? "アカウント作成" : "ログイン"}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form
              className="grid gap-4"
              onSubmit={async (e) => {
                e.preventDefault();
                if (busy) return;
                const name = new FormData(e.currentTarget).get("name");
                setBusy(true);
                setError("");
                try {
                  if (!browserSupportsWebAuthn())
                    throw Error("パスキー対応のブラウザをお使いください");
                  const optionsJSON = await post(
                    register ? "register" : "login",
                    { name },
                  );
                  const response = register
                    ? await startRegistration({ optionsJSON })
                    : await startAuthentication({ optionsJSON });
                  await post("verify", response);
                  if (register) sessionStorage.setItem("onboarding", "1");
                  location.replace("/");
                } catch (err) {
                  setError(
                    err instanceof Error && /[ぁ-龠]/.test(err.message)
                      ? err.message
                      : "認証を完了できませんでした。もう一度お試しください。",
                  );
                  setBusy(false);
                }
              }}
            >
              {register && (
                <label className="grid gap-2 text-sm">
                  表示名
                  <Input
                    name="name"
                    required
                    maxLength={20}
                    autoComplete="username"
                    autoFocus
                  />
                </label>
              )}
              <Button size="lg" type="submit" disabled={busy}>
                {busy ? (
                  <LoaderCircle className="animate-spin" />
                ) : (
                  <Fingerprint />
                )}
                {register ? "Create with passkey" : "Log in with passkey"}
              </Button>
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              <Link
                className="text-center text-sm text-muted-foreground hover:text-foreground"
                to={register ? "/login" : "/register"}
              >
                {register ? "ログインに戻る" : "アカウントを作成"}
              </Link>
            </form>
          </CardContent>
        </Card>
      </section>
    </main>
  );
}
