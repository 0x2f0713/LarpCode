import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { onMount } from "solid-js"
import { DialogLabRuntime, LAB_LOCKED_SERVER, LAB_SERVER } from "@/lab/dialog-runtime"
import type { ServerConnection } from "@/runtime/server/registry"
import { DialogServer } from "./dialog"

const editableServer: ServerConnection.Http = {
  type: "http",
  displayName: "Build cluster",
  http: { url: LAB_SERVER.http.url },
}

function ServerDialogStory(props: { mode: "add" | "edit"; server?: ServerConnection.Http }) {
  const dialog = useDialog()

  const open = () => void dialog.show(() => <DialogServer mode={props.mode} server={props.server} />)

  onMount(open)

  return (
    <Button variant="neutral" onClick={open}>
      {props.mode === "add" ? "Open add server dialog" : "Open edit server dialog"}
    </Button>
  )
}

export default {
  title: "App/Dialogs/Add Server",
  id: "app-dialog-add-server",
}

export const PairingLink = {
  render: () => (
    <DialogLabRuntime>
      <ServerDialogStory mode="add" />
    </DialogLabRuntime>
  ),
}

export const Password = {
  render: () => (
    <DialogLabRuntime servers={[editableServer]}>
      <ServerDialogStory mode="edit" server={editableServer} />
    </DialogLabRuntime>
  ),
}

export const SignedOut = {
  render: () => (
    <DialogLabRuntime servers={[LAB_SERVER, LAB_LOCKED_SERVER]}>
      <ServerDialogStory mode="edit" server={LAB_LOCKED_SERVER} />
    </DialogLabRuntime>
  ),
}
