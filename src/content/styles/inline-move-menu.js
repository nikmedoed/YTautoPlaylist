export function getInlineMoveMenuStyles() {
  return `
  .yta-inline-move-menu {
    position: fixed;
    z-index: 2147483647;
    display: none;
    flex-direction: column;
    gap: 8px;
    padding: 12px 14px;
    background: rgba(17, 17, 17, 0.96);
    border: 1px solid rgba(255, 255, 255, 0.18);
    border-radius: 12px;
    box-shadow: 0 18px 42px rgba(0, 0, 0, 0.4);
    color: #f5f5f5;
    max-width: min(280px, calc(100% - 32px));
    box-sizing: border-box;
  }
  .yta-inline-move-menu[data-visible="1"] {
    display: flex;
  }
  .yta-inline-move-menu__message {
    font-size: 12.5px;
    line-height: 1.35;
    opacity: 0.85;
  }
  .yta-inline-move-menu__buttons {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .yta-inline-move-menu__buttons[data-empty="1"] {
    display: none;
  }
  .yta-inline-move-menu__option {
    border: none;
    border-radius: 8px;
    padding: 9px 12px;
    font-size: 13px;
    font-weight: 600;
    background: rgba(229, 57, 53, 0.95);
    color: #fff;
    cursor: pointer;
    transition: background 0.2s ease, transform 0.15s ease;
    text-align: left;
  }
  .yta-inline-move-menu__option:hover {
    background: rgba(244, 81, 58, 0.98);
    transform: translateY(-1px);
  }
  `;
}
