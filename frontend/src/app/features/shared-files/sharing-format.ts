export function formatSharedFileCount(count: number, hasMore = false): string {
  if (hasMore) {
    return `${count}+ datoteka`;
  }

  const mod10 = count % 10;
  const mod100 = count % 100;

  if (mod10 === 1 && mod100 !== 11) {
    return `${count} datoteka`;
  }

  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return `${count} datoteke`;
  }

  return `${count} datoteka`;
}

export function formatRecipientCount(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;

  if (mod10 === 1 && mod100 !== 11) {
    return `${count} primatelj`;
  }

  return `${count} primatelja`;
}

export function toLocalDateTimeInputValue(value: string | null): string {
  if (value === null) {
    return '';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  const localTimestamp = date.getTime() - date.getTimezoneOffset() * 60_000;
  return new Date(localTimestamp).toISOString().slice(0, 16);
}
