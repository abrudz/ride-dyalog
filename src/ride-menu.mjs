// Adds "Files" as the first item of RIDE's menu bar. RIDE renders the bar from a menu description
// whenever its menu preference changes (D.installMenu), so the item is added to each description
// it renders, leaving RIDE's own untouched.
export function addFilesMenu(D, action) {
  const install = D.installMenu;
  D.installMenu = function installMenu(mx) {
    return install.call(this, [{ "": "&Files", action }, ...mx]);
  };
}
