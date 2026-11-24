"use client";

import { useEffect, useState } from "react";
import { Loader2, UserRound } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/context/auth-context";
import { cityApi, userApi } from "@/lib/api";
import { apiErrorMessage } from "@/components/dashboard/api-error";
import { CityPicker } from "@/components/ui/city-picker";

/**
 * Every agent and agency works in a city (they are listed on that city's
 * property dealers page) and has a mobile number buyers can call. The sign-up
 * form asks for both; an account made with "Continue with Google", or before
 * a question existed, is asked here for whatever is missing, the first time it
 * opens the dashboard.
 */
const PK_MOBILE = /^(?:\+?92|0)\s*3\d{2}[\s-]*\d{7}$/;

export function CityPrompt() {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [needCity, setNeedCity] = useState(false);
  const [needPhone, setNeedPhone] = useState(false);
  const [cities, setCities] = useState<{ _id: string; name: string }[]>([]);
  const [city, setCity] = useState("");
  const [phone, setPhone] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!user || user.role === "ADMIN") return;
    let cancelled = false;
    (async () => {
      try {
        const me = (await userApi.getMe()) as { city?: unknown; phone?: string } | null;
        if (cancelled || !me) return;
        const noCity = !me.city;
        const noPhone = !String(me.phone ?? "").replace(/\D/g, "");
        if (!noCity && !noPhone) return;
        if (noCity) {
          const list = await cityApi.getNames();
          if (cancelled) return;
          setCities([...list].sort((a, b) => a.name.localeCompare(b.name)));
          // No cities to choose from yet: ask only for the phone.
          setNeedCity(list.length > 0);
          if (!list.length && !noPhone) return;
        }
        setNeedPhone(noPhone);
        setOpen(true);
      } catch {
        // Not now — the account page still asks.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user]);

  const phoneOk = !needPhone || PK_MOBILE.test(phone.trim());
  const ready = (!needCity || !!city) && phoneOk;

  const save = async () => {
    if (!ready) return;
    setSaving(true);
    try {
      const digits = phone.replace(/\D/g, "");
      const normalised = digits.startsWith("92") ? `0${digits.slice(2)}` : digits;
      await userApi.updateMe({ ...(needCity ? { city } : {}), ...(needPhone ? { phone: normalised } : {}) });
      setOpen(false);
      toast.success("Profile saved", { description: needCity ? "You are now listed on your city's property dealers page." : "Buyers can now call you." });
    } catch (err) {
      toast.error("Could not save", { description: apiErrorMessage(err, "Please try again.") });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={() => undefined}>
      <DialogContent className="sm:max-w-md" onInteractOutside={(e) => e.preventDefault()} onEscapeKeyDown={(e) => e.preventDefault()} showCloseButton={false}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UserRound className="h-5 w-5 text-primary" /> Complete your profile
          </DialogTitle>
          <DialogDescription>
            {needCity && needPhone
              ? "Your city lists you on its property dealers page, and buyers call you on your mobile number."
              : needCity
                ? "Your profile is listed on your city's property dealers page, where buyers look for an agent."
                : "Buyers and tenants call you on this number."}{" "}
            You can change it later in My Account.
          </DialogDescription>
        </DialogHeader>
        {needCity && (
          <div className="space-y-1.5">
            <Label>Which city do you work in?</Label>
            <CityPicker
              options={cities.map((c) => ({ value: c._id, label: c.name }))}
              value={city}
              onChange={setCity}
              placeholder="Type your city — e.g. Multan"
              ariaLabel="Your city"
              inputClassName="h-11 w-full rounded-md border border-input bg-background text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
        )}
        {needPhone && (
          <div className="space-y-1.5">
            <Label htmlFor="prompt-phone">Mobile number</Label>
            <Input id="prompt-phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="0300 1234567" value={phone} onChange={(e) => setPhone(e.target.value)} className="h-11" />
            {phone.trim() && !phoneOk && <p className="text-sm text-destructive">Enter a Pakistani mobile number, e.g. 0300 1234567</p>}
          </div>
        )}
        <Button className="h-11 w-full" onClick={() => void save()} disabled={!ready || saving}>
          {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
          Save
        </Button>
      </DialogContent>
    </Dialog>
  );
}
