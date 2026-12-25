/**
 * Инструкция по установке портала на телефон — окно плашки «Установите
 * портал» (install-banner.tsx). Шаги, тексты и скриншоты — из клиентского
 * приложения (apps/client/src/components/install-screen.tsx, от владельца).
 *
 * iPhone — две вкладки: iOS 26+ («Поделиться» спрятан под три точки) и ранние
 * версии, первой — подходящая по версии Safari. Android — шаги для Chrome, а в
 * самом Chrome, если он разрешает, — ещё и установка в одно нажатие.
 */
import { useEffect, useState } from "react";
import { Check, Copy, Download, Loader2 } from "lucide-react";

import androidChromeMenu from "@/assets/install/android-chrome-menu-ru.webp";
import chromeIcon from "@/assets/install/chrome-icon.webp";
import iosHomeScreen from "@/assets/install/ios-home-screen-ru.webp";
import iosShareButton from "@/assets/install/ios-share-button.webp";
import iosShareMore from "@/assets/install/ios-share-more-ru.webp";
import safariIcon from "@/assets/install/safari-icon.webp";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { copyText } from "@/lib/copy-text";
import {
  INSTALL_SECONDS,
  markPortalInstalled,
  promptInstall,
  useCanInstall,
  useInstallPhase,
} from "@/lib/notifications/install";
import {
  detectIosGuide,
  detectPlatform,
  isAndroidChrome,
  splitStepText,
  type IosGuide,
} from "@/lib/pwa-install";
import { cn } from "@/lib/utils";

type Step = {
  text: string;
  /** Подсказка мелким шрифтом под шагом. */
  hint?: string;
  image?: string;
  /** Под шагом — адрес портала и «Скопировать ссылку». */
  copyLink?: boolean;
};

const BROWSER_ICONS: Record<string, string> = { Safari: safariIcon, Chrome: chromeIcon };

const IOS_STEPS: Record<IosGuide, Step[]> = {
  ios26: [
    { text: "Откройте эту ссылку в браузере Safari", copyLink: true },
    {
      text: "Нажмите на три точки справа внизу — «Поделиться» — «Показать больше»",
      image: iosShareMore,
    },
    {
      text: "Выберите «На экран „Домой“», включите опцию «Открыть как веб-приложение» и нажмите «Добавить»",
      image: iosHomeScreen,
    },
  ],
  legacy: [
    { text: "Откройте эту ссылку в браузере Safari", copyLink: true },
    { text: "Перейдите на сайт и нажмите на иконку «Поделиться»", image: iosShareButton },
    { text: "Выберите пункт «На экран „Домой“» и нажмите «Добавить»", image: iosHomeScreen },
  ],
};

const ANDROID_STEPS: Step[] = [
  { text: "Откройте эту ссылку в браузере Chrome", copyLink: true },
  {
    text: "Перейдите на сайт и нажмите на три точки в правом верхнем углу Chrome",
    image: androidChromeMenu,
  },
  {
    text: "Выберите «Добавить на главный экран»",
    hint: "Иногда пункт называется «Установить приложение» или «Установить и создать ярлык». Если появится выбор — нажмите «Установить».",
  },
];

export function InstallGuide({ onInstalled }: { onInstalled: () => void }) {
  // Окно открывают нажатием — navigator уже есть.
  const [device] = useState(() => {
    const ua = window.navigator.userAgent;
    return {
      android: detectPlatform(ua, window.navigator.maxTouchPoints) === "android",
      oneTap: isAndroidChrome(ua),
    };
  });
  const [iosGuide, setIosGuide] = useState<IosGuide>(() =>
    detectIosGuide(window.navigator.userAgent),
  );
  const steps = device.android ? ANDROID_STEPS : IOS_STEPS[iosGuide];

  return (
    <div className="space-y-6">
      {device.oneTap && <OneTapInstall />}
      {!device.android && (
        <SegmentedControl
          aria-label="Версия iOS"
          fullWidth
          value={iosGuide}
          onChange={setIosGuide}
          options={[
            { value: "ios26", label: "iOS 26+" },
            { value: "legacy", label: "Ранние версии" },
          ]}
        />
      )}
      <ol className="space-y-6">
        {steps.map((step, i) => (
          <StepItem key={step.text} n={i + 1} step={step} last={i === steps.length - 1} />
        ))}
      </ol>
      <Finish
        title="Готово!"
        text={
          device.android
            ? "Значок портала появится на главном экране — открывайте портал с него."
            : "Значок портала появится на экране «Домой». Откройте портал с него и войдите ещё раз."
        }
      />
      <div className="space-y-3 border-t pt-4 text-center">
        <p className="text-sm text-muted-foreground">
          Уже установили? Открывайте портал со значка, а плашку в браузере можно убрать.
        </p>
        <Button
          variant="outline"
          className="w-full"
          onClick={() => {
            markPortalInstalled();
            onInstalled();
          }}
        >
          Портал уже установлен
        </Button>
      </div>
    </div>
  );
}

function StepItem({ n, step, last }: { n: number; step: Step; last: boolean }) {
  return (
    <li className="relative flex gap-3">
      {/* Линия от кружка к кружку следующего шага. */}
      {!last && (
        <span
          aria-hidden
          className="absolute top-8 -bottom-5 left-[13px] w-0.5 rounded-full bg-border"
        />
      )}
      <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-bold text-primary-foreground">
        {n}
      </span>
      <div className="min-w-0 flex-1 pt-0.5">
        <p className="text-base leading-snug">
          <StepText text={step.text} />
        </p>
        {step.hint && (
          <p className="mt-1.5 text-sm leading-snug text-muted-foreground">
            <StepText text={step.hint} />
          </p>
        )}
        {step.copyLink && <CopyLink />}
        {step.image && (
          <img
            src={step.image}
            alt=""
            width={720}
            height={364}
            decoding="async"
            className="mt-3 h-auto w-full rounded-lg border"
          />
        )}
      </div>
    </li>
  );
}

/** Названия кнопок телефона — жирным, браузер — жирным со значком. */
function StepText({ text }: { text: string }) {
  return splitStepText(text).map((part, i) =>
    part.kind === "plain" ? (
      part.text
    ) : part.kind === "quoted" ? (
      <b key={i} className="font-semibold">
        {part.text}
      </b>
    ) : (
      <b key={i} className="font-semibold whitespace-nowrap">
        <img
          src={BROWSER_ICONS[part.text]}
          alt=""
          className="mr-1 inline-block size-5 align-[-0.3em]"
        />
        {part.text}
      </b>
    ),
  );
}

/** Установка в одно нажатие — только настоящий Chrome на Android. */
function OneTapInstall() {
  const canInstall = useCanInstall();
  const phase = useInstallPhase();

  if (phase === "installed") {
    return (
      <Finish title="Готово!" text="Портал установлен — откройте его с главного экрана телефона." />
    );
  }
  if (phase === "installing") {
    return (
      <div role="status" className="flex items-center gap-3 rounded-lg bg-muted p-4">
        <Loader2 className="size-6 shrink-0 animate-spin" />
        <p className="text-sm font-medium">
          Портал будет установлен в течение {INSTALL_SECONDS} секунд
        </p>
      </div>
    );
  }
  if (!canInstall && phase === "idle") return null;
  return (
    <div className="space-y-3 rounded-lg bg-muted p-4 text-center">
      {(canInstall || phase === "prompting") && (
        <Button
          size="lg"
          className="w-full"
          disabled={phase === "prompting"}
          onClick={() => void promptInstall()}
        >
          {phase === "prompting" ? <Loader2 className="animate-spin" /> : <Download />}
          Установить портал
        </Button>
      )}
      <p className="text-sm text-muted-foreground">
        {phase === "failed"
          ? "Не удалось открыть установку — установите портал по шагам ниже"
          : "Или установите вручную по шагам ниже"}
      </p>
    </div>
  );
}

function Finish({ title, text }: { title: string; text: string }) {
  return (
    <div className="flex gap-3 rounded-lg bg-muted p-4">
      <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white">
        <Check className="size-4" strokeWidth={3} />
      </span>
      <div className="min-w-0 flex-1 pt-0.5">
        <p className="font-semibold">{title}</p>
        <p className="mt-0.5 text-sm text-muted-foreground">{text}</p>
      </div>
    </div>
  );
}

/**
 * Адрес портала и «Скопировать ссылку»: портал часто открывают из мессенджера,
 * а установить его можно только из Safari (iPhone) или Chrome (Android).
 */
function CopyLink() {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    if (state !== "copied") return;
    const id = window.setTimeout(() => setState("idle"), 2500);
    return () => window.clearTimeout(id);
  }, [state]);

  return (
    <div className="mt-3 space-y-2">
      <div className="rounded-md border bg-muted/50 px-3 py-2 text-base font-medium break-all select-all">
        {window.location.host}
      </div>
      <Button
        className="w-full"
        onClick={async () =>
          setState((await copyText(`${window.location.origin}/`)) ? "copied" : "failed")
        }
      >
        {state === "copied" ? <Check /> : <Copy />}
        {state === "copied" ? "Ссылка скопирована" : "Скопировать ссылку"}
      </Button>
      <p className={cn("text-sm text-destructive", state !== "failed" && "hidden")}>
        Не удалось скопировать — выделите ссылку и скопируйте её вручную
      </p>
    </div>
  );
}
