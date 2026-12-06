// Runs in the dashboard page. The extension renders all content. This script shows
// it and reports clicks. It loads nothing and knows nothing about the project.
(() => {
  "use strict";
  const vscode = acquireVsCodeApi();
  const busy = document.getElementById("busy");
  const tip = document.getElementById("tip");
  const saved = vscode.getState() ?? {};
  const open = new Set(saved.open ?? []);
  let restoreScroll = saved.scroll;
  let tab = saved.tab ?? "plan";

  const save = () => vscode.setState({ open: [...open], scroll: window.scrollY, tab });
  const keyOf = (element) =>
    element?.id || (element?.dataset?.action ? `${element.dataset.action} ${element.dataset.argument ?? ""}` : "");

  function update(sections) {
    const focused = keyOf(document.activeElement);
    for (const [id, content] of Object.entries(sections)) {
      const section = document.getElementById(id);
      if (!section) {
        continue;
      }
      // A version that is being typed must survive an update.
      const input = section.querySelector("input:focus");
      const typed = input && { value: input.value, id: input.id };
      section.innerHTML = content;
      section.dataset.empty = String(content.trim() === "");
      for (const element of section.querySelectorAll("[data-grow]")) {
        element.style.flexGrow = element.dataset.grow;
      }
      for (const details of section.querySelectorAll("details[data-key]")) {
        details.open = open.has(details.dataset.key);
      }
      if (typed) {
        const next = document.getElementById(typed.id);
        next.value = typed.value;
        next.focus();
      }
    }
    showTab(tab);
    if (focused && document.activeElement === document.body) {
      [...document.querySelectorAll("button, input")].find((element) => keyOf(element) === focused)?.focus();
    }
    if (restoreScroll !== undefined) {
      window.scrollTo(0, restoreScroll);
      restoreScroll = undefined;
    }
  }

  /**
   * Shows the sections of one tab. A tab whose sections are all empty is hidden, and then the
   * first tab with content is shown. Without the tab bar, before an analysis, all content shows.
   */
  function showTab(next) {
    const sections = [...document.querySelectorAll("main > section")];
    const hasContent = (id) => sections.some((section) => section.dataset.tab === id && section.dataset.empty !== "true");
    const tabs = [...document.querySelectorAll("#nav [data-tab]")];
    for (const button of tabs) {
      button.hidden = !hasContent(button.dataset.tab);
    }
    const shown = tabs.filter((button) => !button.hidden);
    if (shown.length > 0 && !shown.some((button) => button.dataset.tab === next)) {
      next = shown[0].dataset.tab;
    }
    tab = next;
    for (const section of sections) {
      const empty = section.dataset.empty === "true";
      section.hidden = empty || (shown.length > 0 && section.dataset.tab !== undefined && section.dataset.tab !== tab);
    }
    for (const button of document.querySelectorAll("[data-tab]:not(section)")) {
      const current = button.dataset.tab === tab;
      button.classList.toggle("selected", current);
      if (button.classList.contains("tab")) {
        button.setAttribute("aria-current", current ? "page" : "false");
      }
    }
  }

  function openTab(next) {
    if (next !== tab) {
      showTab(next);
      save();
    }
    const nav = document.getElementById("nav");
    if (nav && nav.getBoundingClientRect().top < 0) {
      nav.scrollIntoView({ block: "start" });
    }
  }

  function send(action, argument) {
    if (!["setFilter", "openFile", "clearScan"].includes(action)) {
      busy.textContent = "Working…";
      document.body.classList.add("working");
    }
    vscode.postMessage({ action, argument });
  }

  window.addEventListener("message", ({ data }) => {
    if (data.type === "update") {
      update(data.sections);
      const reveal = data.reveal && document.getElementById(data.reveal);
      if (reveal) {
        if (reveal.dataset.tab) {
          showTab(reveal.dataset.tab);
          save();
        }
        reveal.scrollIntoView({ block: "start" });
      }
    } else if (data.type === "idle") {
      busy.textContent = "";
      document.body.classList.remove("working");
    }
  });

  document.addEventListener("click", (event) => {
    const tabButton = event.target.closest("button[data-tab]");
    if (tabButton) {
      openTab(tabButton.dataset.tab);
      return;
    }
    const button = event.target.closest("button[data-action]");
    if (button) {
      send(button.dataset.action, JSON.parse(button.dataset.argument));
    }
  });

  document.addEventListener("submit", (event) => {
    event.preventDefault();
    const value = new FormData(event.target).get("value").trim();
    if (value) {
      send(event.target.dataset.action, value);
    }
  });

  // "toggle" does not bubble.
  document.addEventListener(
    "toggle",
    ({ target }) => {
      if (target.dataset?.key && target.isConnected) {
        open[target.open ? "add" : "delete"](target.dataset.key);
        save();
      }
    },
    true,
  );
  window.addEventListener("scroll", save, { passive: true });

  function showTip(row, x, y) {
    const [title, ...lines] = JSON.parse(row.dataset.tip);
    const heading = document.createElement("strong");
    heading.textContent = title;
    tip.replaceChildren(
      heading,
      ...lines.map((line) => {
        const element = document.createElement("div");
        element.textContent = line;
        return element;
      }),
    );
    tip.hidden = false;
    tip.style.left = `${Math.max(8, Math.min(x + 12, window.innerWidth - tip.offsetWidth - 8))}px`;
    tip.style.top = `${Math.max(8, Math.min(y + 12, window.innerHeight - tip.offsetHeight - 8))}px`;
  }
  document.addEventListener("pointermove", (event) => {
    const row = event.target.closest?.("[data-tip]");
    if (row) {
      showTip(row, event.clientX, event.clientY);
    } else {
      tip.hidden = true;
    }
  });
  document.addEventListener("focusin", ({ target }) => {
    const row = target.closest("[data-tip]");
    if (row?.matches(":focus-visible")) {
      const { left, bottom } = row.getBoundingClientRect();
      showTip(row, left, bottom);
    }
  });
  document.addEventListener("focusout", () => {
    tip.hidden = true;
  });

  vscode.postMessage({ action: "ready" });
})();
