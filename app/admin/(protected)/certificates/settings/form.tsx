"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { saveSettingsAction } from "../actions";
import { certificateErrorMessage } from "@/lib/certificates/labels";

type Settings = {
  numberPrefix: string;
  sequenceDigits: number;
  defaultDelivery: "profile" | "profile_email";
  externalLinkDays: number;
  allowExternal: boolean;
  signatoryName: string | null;
  signatoryTitle: string | null;
  canEdit: boolean;
  updatedAt: string | null;
};

export function SettingsForm({ initial }: { initial: Settings }) {
  const [s, setS] = useState(initial);
  const [message, setMessage] = useState<{
    error: boolean;
    text: string;
  } | null>(null);
  const [pending, setPending] = useState(false);
  const d = !s.canEdit || pending;
  const year = new Date().getFullYear().toString().slice(2);
  return (
    <form
      className="grid max-w-2xl gap-6 rounded-lg border p-5"
      aria-label="Certificate settings"
      onSubmit={async (e) => {
        e.preventDefault();
        setPending(true);
        setMessage(null);
        const result = await saveSettingsAction({
          numberPrefix: s.numberPrefix,
          sequenceDigits: s.sequenceDigits,
          defaultDelivery: s.defaultDelivery,
          externalLinkDays: s.externalLinkDays,
          allowExternal: s.allowExternal,
          signatoryName: s.signatoryName ?? "",
          signatoryTitle: s.signatoryTitle ?? "",
        });
        setPending(false);
        setMessage(
          result.code === "SUCCESS"
            ? { error: false, text: "Settings saved." }
            : {
                error: true,
                text:
                  result.code === "VALIDATION_ERROR"
                    ? "Check the values: the prefix is 1 to 10 capital letters or digits starting with a letter, 3 to 8 digits, and 1 to 365 days."
                    : certificateErrorMessage(result.code),
              }
        );
      }}
    >
      {!s.canEdit && (
        <p className="text-sm text-muted-foreground">
          You can read these settings; changing them needs the Certificate
          settings permission.
        </p>
      )}
      <fieldset className="grid gap-3" disabled={d}>
        <legend className="mb-1 font-semibold">Numbering</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1">
            <Label htmlFor="s-prefix">Prefix</Label>
            <Input
              id="s-prefix"
              value={s.numberPrefix}
              maxLength={10}
              onChange={(e) =>
                setS({ ...s, numberPrefix: e.target.value.toUpperCase() })
              }
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="s-digits">Sequence digits</Label>
            <Input
              id="s-digits"
              type="number"
              min={3}
              max={8}
              value={s.sequenceDigits}
              onChange={(e) =>
                setS({ ...s, sequenceDigits: Number(e.target.value) })
              }
            />
          </div>
        </div>
        <p className="text-sm text-muted-foreground">
          Next numbers look like{" "}
          <span className="font-mono">{`${s.numberPrefix || "ES"}-${year}-${"1".padStart(Math.min(8, Math.max(3, s.sequenceDigits || 4)), "0")}-K7QDX`}</span>
          : prefix, year, a sequence that restarts each year, and five random
          characters, so numbers cannot be guessed. Changing these affects only
          new certificates.
        </p>
      </fieldset>
      <fieldset className="grid gap-3" disabled={d}>
        <legend className="mb-1 font-semibold">Issuance policy</legend>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={s.allowExternal}
            onChange={(e) => setS({ ...s, allowExternal: e.target.checked })}
          />{" "}
          Allow certificates for people outside the Society (no account is
          created for them)
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1">
            <Label htmlFor="s-sname">Default authorized signatory</Label>
            <Input
              id="s-sname"
              value={s.signatoryName ?? ""}
              maxLength={120}
              onChange={(e) => setS({ ...s, signatoryName: e.target.value })}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="s-stitle">Signatory title</Label>
            <Input
              id="s-stitle"
              value={s.signatoryTitle ?? ""}
              maxLength={120}
              onChange={(e) => setS({ ...s, signatoryTitle: e.target.value })}
            />
          </div>
        </div>
      </fieldset>
      <fieldset className="grid gap-3" disabled={d}>
        <legend className="mb-1 font-semibold">Delivery</legend>
        <div className="grid gap-1">
          <Label htmlFor="s-delivery">Default delivery</Label>
          <select
            id="s-delivery"
            className="h-9 rounded-md border bg-background px-3 text-sm"
            value={s.defaultDelivery}
            onChange={(e) =>
              setS({
                ...s,
                defaultDelivery: e.target.value as Settings["defaultDelivery"],
              })
            }
          >
            <option value="profile">Profile only (no automatic email)</option>
            <option value="profile_email">Profile and email</option>
          </select>
        </div>
        <div className="grid gap-1">
          <Label htmlFor="s-days">
            External download links stay valid for (days)
          </Label>
          <Input
            id="s-days"
            type="number"
            min={1}
            max={365}
            value={s.externalLinkDays}
            onChange={(e) =>
              setS({ ...s, externalLinkDays: Number(e.target.value) })
            }
          />
        </div>
      </fieldset>
      {s.canEdit && (
        <div>
          <Button type="submit" disabled={pending}>
            Save settings
          </Button>
        </div>
      )}
      {message && (
        <p
          role={message.error ? "alert" : "status"}
          className={`text-sm ${message.error ? "text-destructive" : ""}`}
        >
          {message.text}
        </p>
      )}
    </form>
  );
}
