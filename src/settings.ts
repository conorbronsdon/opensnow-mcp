/** Resorts from a comma-separated setting, such as OPENSNOW_FAVORITES=alta,snowbird. */
export function placeList(setting: string | undefined): string[] {
  return (setting ?? "")
    .split(/[,\n]/)
    .map((place) => place.trim())
    // Some clients pass an option the user left empty as its literal placeholder, "${user_config.x}".
    .filter((place) => place !== "" && !place.startsWith("${"));
}
