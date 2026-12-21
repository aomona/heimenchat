import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Camera, AudioLines } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import "../style.css";
export const Route = createFileRoute("/onboarding")({ component: Onboarding });
const colors = ["#2357ce", "#187663", "#ab4c34", "#8146a1", "#435267"];
function Onboarding() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [name, setName] = useState(""),
    [color, setColor] = useState(colors[0]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  function initial(bg: string, label: string) {
    const ctx = canvas.current!.getContext("2d")!;
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 128, 128);
    ctx.fillStyle = "white";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "600 60px system-ui";
    ctx.fillText(Array.from(label)[0]?.toUpperCase() ?? "", 64, 64);
    setColor(bg);
    setError("");
  }
  useEffect(() => {
    fetch("/api/auth/session")
      .then((r) => r.json())
      .then((data) => {
        if (!canvas.current) return;
        if (!data.name) return location.replace("/login");
        setName(data.name);
        initial(colors[0], data.name);
        if (data.icon) {
          const img = new Image();
          img.onload = () => {
            canvas.current?.getContext("2d")?.drawImage(img, 0, 0);
            setColor("");
          };
          img.src = "/api/auth/icon/" + data.icon;
        }
      });
  }, []);
  async function upload(file?: File) {
    if (!file) return;
    if (
      file.size > 5 * 1024 * 1024 ||
      !["image/png", "image/jpeg", "image/webp"].includes(file.type)
    )
      return setError("5 MB 以下の PNG、JPEG、WebP を選択してください");
    setBusy(true);
    try {
      const img = await createImageBitmap(file);
      const ctx = canvas.current!.getContext("2d")!;
      const s = Math.min(img.width, img.height);
      ctx.fillStyle = "#242424";
      ctx.fillRect(0, 0, 128, 128);
      ctx.drawImage(
        img,
        (img.width - s) / 2,
        (img.height - s) / 2,
        s,
        s,
        0,
        0,
        128,
        128,
      );
      img.close();
      setColor("");
      setError("");
    } catch {
      setError("画像を読み込めませんでした");
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    setBusy(true);
    try {
      const body = await new Promise<Blob | null>((resolve) =>
        canvas.current!.toBlob(resolve, "image/jpeg", 0.9),
      );
      if (!body) throw Error();
      const res = await fetch("/api/auth/icon", { method: "POST", body });
      if (!res.ok) throw Error();
      location.replace("/");
    } catch {
      setError("保存できませんでした");
      setBusy(false);
    }
  }
  return (
    <main className="grid min-h-dvh place-items-center px-5 bg-[radial-gradient(var(--muted)_1px,transparent_1px)] bg-size-[24px_24px]">
      <section className="w-full max-w-sm space-y-6">
        <div className="flex justify-center gap-2 text-xl font-bold">
          <AudioLines />
          heimenchat
        </div>
        <Card className="p-3 py-7">
          <CardHeader>
            <CardTitle className="text-center text-xl">
              アイコンを設定
            </CardTitle>
          </CardHeader>
          <CardContent className="grid justify-items-center gap-4">
            <label className="relative cursor-pointer">
              <canvas
                ref={canvas}
                width="128"
                height="128"
                className="size-24 rounded-full"
              />
              <span className="absolute bottom-0 right-0 rounded-full bg-foreground p-2 text-background">
                <Camera size={16} />
              </span>
              <input
                className="sr-only"
                aria-label="画像を選択"
                type="file"
                disabled={busy || !name}
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => upload(e.target.files?.[0])}
              />
            </label>
            <b>{name}</b>
            <div className="flex gap-3">
              {colors.map((c, i) => (
                <button
                  key={c}
                  disabled={busy}
                  aria-label={["青", "緑", "朱", "紫", "グレー"][i]}
                  aria-pressed={color === c}
                  className="size-7 rounded-full aria-pressed:ring-2 ring-offset-2 ring-offset-card"
                  style={{ background: c }}
                  onClick={() => initial(c, name)}
                />
              ))}
            </div>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <Button
              className="mt-2 w-full"
              disabled={busy || !name}
              onClick={save}
            >
              保存して広場へ
            </Button>
            <a className="text-sm text-muted-foreground" href="/">
              そのまま入る
            </a>
          </CardContent>
        </Card>
      </section>
    </main>
  );
}
