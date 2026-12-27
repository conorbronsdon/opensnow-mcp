/** Resorts from a setting such as OPENSNOW_FAVORITES=alta,snowbird. With a semicolon anywhere, names can contain commas. */
export function placeList(setting: string | undefined): string[] {
  const text = setting ?? "";
  return text
    .split(text.includes(";") ? /[;\n]/ : /[,\n]/)
    .map((place) => place.trim())
    // Some clients pass an option the user left empty as its literal placeholder, "${user_config.x}".
    .filter((place) => place !== "" && !place.startsWith("${"));
}
