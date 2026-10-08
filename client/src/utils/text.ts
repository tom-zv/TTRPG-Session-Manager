/** Upper-cases the first character; an empty or missing value gives an empty string. */
export const capitalize = (value: string | undefined): string => {
  if (!value) return "";
  return value.charAt(0).toUpperCase() + value.slice(1);
};
