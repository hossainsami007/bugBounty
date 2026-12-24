import Workspace from "../../workspace";

export default function SupplierLayout({ children }: { children: React.ReactNode }) {
  return <Workspace role="supplier">{children}</Workspace>;
}
