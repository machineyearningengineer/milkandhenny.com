/** "Wizkid feat. Tems", "wizkid & tems" and "Wizkid x Tems" all start with who to look for: Wizkid. */
const JOINED = /\s*(?:,|&|\+|\/|\b(?:and|x|vs|with|feat|ft|featuring)\b\.?)\s*/;

const plain = (value: string) =>
  value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[’'`]/g, "");
const letters = (value: string) => value.replace(/[^\p{L}\p{N}]/gu, "");

const titleKey = (title: string) =>
  letters(
    plain(title)
      .replace(/[([]?\s*\b(?:feat|ft|featuring)\b.*$/, "")
      .replace(/&/g, "and")
      .replace(/^the\s+/, ""),
  ) || letters(plain(title));

const artistKeys = (artist: string) =>
  plain(artist)
    .split(JOINED)
    .map((name) => letters(name.replace(/^the\s+/, "")))
    .filter(Boolean);

/** How many letters are missing, extra, wrong or swapped with the next one, giving up past `most`. */
export function typos(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let before: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1];
      row[j] = Math.min(last[j]! + 1, row[j - 1]! + 1, last[j - 1]! + (same ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        row[j] = Math.min(row[j]!, before[j - 2]! + 1);
    }
    before = last;
    last = row;
  }
  return last[b.length]!;
}

/** Short names are often one letter from a different one, and a number always matters. */
function close(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.replace(/\D/g, "") !== b.replace(/\D/g, "")) return false;
  const length = Math.min(a.length, b.length);
  const most = length < 5 ? 0 : length < 9 ? 1 : 2;
  return most > 0 && typos(a, b, most) <= most;
}

type Named = { title: string; artist: string };

/**
 * The song already on the list that somebody means, allowing for case, accents, punctuation, who else is on it and
 * a slip of the thumb. Both the title and an artist have to agree: two songs can share either one.
 */
export function findSame<T extends Named>(songs: readonly T[], wanted: Named): T | undefined {
  const title = titleKey(wanted.title);
  const artists = artistKeys(wanted.artist);
  const by = (same: (a: string, b: string) => boolean) =>
    songs.find(
      (song) =>
        same(titleKey(song.title), title) &&
        artistKeys(song.artist).some((name) => artists.some((other) => same(name, other))),
    );
  return by((a, b) => a === b) ?? by(close);
}
