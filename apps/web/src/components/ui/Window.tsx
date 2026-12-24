import { X } from "lucide-react";
import type { ReactNode } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useScrollLock } from "../../lib/scrollLock.ts";
import { Button } from "./Button.tsx";
import { Icon } from "./Icon.tsx";
import styles from "./Window.module.css";

/**
 * A few questions over the page, which doesn't move: a compact window in the middle on wide
 * screens, a sheet from the bottom on phones (docs/design.md, «La finestra»). Escape, «Chiudi» and
 * a press outside close it, and the focus goes back to what had it. Mount it to open it. `busy`: a
 * request is on its way, and closing now would hide how it ended.
 */
export function Window({ title, busy = false, onClose, children }: { title: string; busy?: boolean; onClose: () => void; children: ReactNode }) {
  useScrollLock();
  return (
    <ModalOverlay
      className={styles.overlay!}
      isOpen
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Modal className={styles.window!}>
        <Dialog className={styles.dialog!}>
          <div className={styles.head}>
            <Heading slot="title" level={2} className={styles.title!}>
              {title}
            </Heading>
            <Button variant="quiet" className={styles.close} aria-label="Chiudi" onClick={onClose} disabled={busy}>
              <Icon as={X} size={20} />
            </Button>
          </div>
          {children}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/** The buttons that end a window: side by side and as wide as it, stacked where the words don't fit. */
export function WindowActions({ children }: { children: ReactNode }) {
  return <div className={`${styles.actions} fill-rows`}>{children}</div>;
}
