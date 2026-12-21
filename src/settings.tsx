import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogHeader,
  DialogFooter,
} from "@/components/ui/dialog";
import { Card, CardContent } from "@/components/ui/card";
import Avatar from "boring-avatars";
import {
  Camera,
  Check,
  Headphones,
  LogOut,
  Shuffle,
  UserRound,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import type { Person } from "./model";
import { Button } from "./components/ui/button";

const styles = [
  "beam",
  "marble",
  "bauhaus",
  "pixel",
  "sunset",
  "ring",
  "geometric",
  "abstract",
] as const;
const palette = ["#6775ff", "#ffbf76", "#ef7899", "#325371", "#68d6bf"];
export function SettingsModal({
  me,
  onClose,
  first,
  audio,
}: {
  me: Person;
  onClose: () => void;
  first: boolean;
  audio: ReactNode;
}) {
  const [tab, setTab] = useState<"profile" | "audio">("profile");
  const [choice, setChoice] = useState(me.icon ? -1 : 0);
  const [seed, setSeed] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null),
    preview = useRef<HTMLDivElement>(null);
  const [custom, setCustom] = useState("");
  const label = seed ? me.name + seed : me.name;
  async function upload(image?: File) {
    if (!image) return;
    if (
      image.size > 5 * 1024 * 1024 ||
      !["image/png", "image/jpeg", "image/webp"].includes(image.type)
    )
      return setError("5 MB 以下の PNG、JPEG、WebP を選択してください");
    setBusy(true);
    try {
      const img = await createImageBitmap(image);
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 128;
      const ctx = canvas.getContext("2d")!;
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
      setCustom(canvas.toDataURL());
      setChoice(-2);
      setError("");
    } catch {
      setError("画像を読み込めませんでした");
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (choice === -1) return onClose();
    setBusy(true);
    try {
      const img = new Image();
      img.src =
        choice === -2
          ? custom
          : "data:image/svg+xml;charset=utf-8," +
            encodeURIComponent(
              new XMLSerializer().serializeToString(
                preview.current!.querySelector("svg")!,
              ),
            );
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 128;
      canvas.getContext("2d")!.drawImage(img, 0, 0, 128, 128);
      const body = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.93),
      );
      if (
        !body ||
        !(await fetch("/api/auth/icon", { method: "POST", body })).ok
      )
        throw Error();
      onClose();
    } catch {
      setError("保存できませんでした");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="h-[min(92svh,494px)] sm:h-[min(92svh,540px)] grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden md:grid-rows-1 lg:h-[min(92svh,350px)] p-0 sm:max-w-[min(94vw,900px)] md:grid-cols-[186px_minmax(0,1fr)]">
        <nav className="flex gap-1 border-b bg-muted/40 p-2 pr-11 md:flex-col md:border-b-0 md:border-r md:p-3 md:py-6">
          <p className="hidden px-3 pb-2 text-xs font-semibold text-muted-foreground md:block">
            ユーザー設定
          </p>
          {(["profile", "audio"] as const).map((item) => (
            <Button
              key={item}
              size="sm"
              variant={tab === item ? "secondary" : "ghost"}
              className="justify-start"
              aria-pressed={tab === item}
              onClick={() => setTab(item)}
            >
              {item === "profile" ? (
                <>
                  <UserRound />
                  プロフィール
                </>
              ) : (
                <>
                  <Headphones />
                  音声
                </>
              )}
            </Button>
          ))}
          <Button
            size="sm"
            variant="ghost"
            className="mt-auto justify-start"
            aria-label="ログアウト"
            onClick={async () => {
              if (
                (
                  await fetch("/api/auth/logout", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: "{}",
                  })
                ).ok
              )
                location.replace("/login");
            }}
          >
            <LogOut />
            <span className="hidden md:inline">ログアウト</span>
          </Button>
        </nav>
        <section className="flex min-h-0 min-w-0 flex-col overflow-y-auto p-5 md:p-7">
          <DialogHeader className="mb-5">
            <DialogTitle>
              {tab === "profile" ? "プロフィール" : "音声の距離"}
            </DialogTitle>
          </DialogHeader>
          <div
            hidden={tab !== "profile"}
            className="flex flex-1 flex-col [&[hidden]]:hidden"
          >
            <div className="flex flex-wrap-reverse items-stretch justify-between gap-5">
              <div className="min-w-0 flex-auto w-full lg:w-auto lg:flex-1">
                <div className="mb-4 flex items-center justify-between text-sm font-medium">
                  アバター
                  <Button
                    aria-label="シャッフル"
                    size="icon-sm"
                    variant="ghost"
                    onClick={() => {
                      setSeed(seed + 1);
                      if (choice < 0) setChoice(0);
                    }}
                  >
                    <Shuffle />
                  </Button>
                </div>
                <div className="grid grid-cols-8 gap-2 max-w-[376px]">
                  {styles.map((v, i) => (
                    <button
                      key={v}
                      aria-label={v}
                      aria-pressed={choice === i}
                      className="relative aspect-square w-full rounded-full transition-transform hover:scale-105 aria-pressed:ring-2 ring-ring ring-offset-2 ring-offset-popover"
                      onClick={() => {
                        setChoice(i);
                        setError("");
                      }}
                    >
                      <Avatar
                        name={label + v}
                        size="100%"
                        variant={v}
                        colors={palette}
                      />
                      {choice === i && (
                        <Check
                          className="absolute right-0 bottom-0 rounded-full bg-primary text-primary-foreground p-0.5"
                          size={13}
                        />
                      )}
                    </button>
                  ))}
                </div>
                <input
                  ref={file}
                  hidden
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => {
                    upload(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
                <Button
                  className="mt-6 w-full"
                  variant="outline"
                  disabled={busy}
                  onClick={() => file.current?.click()}
                >
                  <Camera />
                  画像をアップロード
                </Button>
              </div>
              <Card className="w-full justify-center lg:w-[210px]">
                <CardContent className="flex flex-col items-center gap-2">
                  <div
                    ref={preview}
                    className="[&>svg]:size-full size-16 overflow-hidden rounded-full"
                  >
                    {choice >= 0 ? (
                      <Avatar
                        square
                        name={label + styles[choice]}
                        variant={styles[choice]}
                        colors={palette}
                        size={128}
                      />
                    ) : (
                      <img
                        alt=""
                        src={
                          choice === -2 ? custom : "/api/auth/icon/" + me.icon
                        }
                      />
                    )}
                  </div>
                  <p className="break-all font-medium">{me.name}</p>
                  <p className="text-xs text-muted-foreground">広場 01</p>
                </CardContent>
              </Card>
            </div>
            {error && (
              <p role="alert" className="mt-3 text-sm text-destructive">
                {error}
              </p>
            )}
            <div className="min-h-5" />
            <DialogFooter className="mt-auto -mx-5 -mb-5 flex-row justify-between sm:justify-end md:-mx-7 md:-mb-7">
              <Button
                className="px-2 sm:px-2.5"
                variant="outline"
                disabled={busy}
                onClick={onClose}
              >
                {first ? "そのまま入る" : "キャンセル"}
              </Button>
              <Button
                className="px-2 sm:px-2.5"
                disabled={busy}
                onClick={save}
              >
                {first ? "保存して広場へ" : "変更を保存"}
              </Button>
            </DialogFooter>
          </div>
          {tab === "audio" && <div className="grid gap-8">{audio}</div>}
        </section>
      </DialogContent>
    </Dialog>
  );
}
