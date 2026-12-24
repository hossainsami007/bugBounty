import Workspace from "../workspace";

export default function BuyerLayout({ children }: { children: React.ReactNode }) {
  return <Workspace role="buyer">{children}</Workspace>;
}
