// lib/jakarta-time.js — time-of-day helpers in Asia/Jakarta (UTC+7, no DST)

const TZ = 'Asia/Jakarta';

export function jakartaHour(date = new Date()) {
  // Use Intl to get the hour in Asia/Jakarta. No DST in WIB, so safe.
  const fmt = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit', hour12: false, timeZone: TZ,
  });
  return parseInt(fmt.format(date), 10);
}

export function jakartaGreetingId(date = new Date()) {
  const h = jakartaHour(date);
  if (h >= 4  && h < 11) return 'Pagi';
  if (h >= 11 && h < 15) return 'Siang';
  if (h >= 15 && h < 18) return 'Sore';
  return 'Malam';
}

export function jakartaGreetingEn(date = new Date()) {
  const h = jakartaHour(date);
  if (h >= 4 && h < 12) return 'Morning';
  if (h >= 12 && h < 17) return 'Afternoon';
  if (h >= 17 && h < 21) return 'Evening';
  return 'Night';
}

export function jakartaNowIso(date = new Date()) {
  // YYYY-MM-DDTHH:mm:ss+07:00
  const fmt = new Intl.DateTimeFormat('sv-SE', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  });
  return fmt.format(date).replace(' ', 'T') + '+07:00';
}
