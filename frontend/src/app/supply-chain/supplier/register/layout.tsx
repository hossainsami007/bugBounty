import Workspace from "../../workspace";

export default function ProfileLayout({ children }: { children: React.ReactNode }) {
  return <Workspace role="supplier" onboarding>{children}</Workspace>;
}
