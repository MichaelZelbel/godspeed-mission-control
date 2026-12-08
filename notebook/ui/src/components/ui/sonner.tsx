import { useTheme } from "next-themes";
import { Toaster as Sonner, toast } from "sonner";
import { useMediaQuery } from "@/hooks/use-mobile";

type ToasterProps = React.ComponentProps<typeof Sonner>;

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme();
  // On a phone the header's menu button is at the top: notices go to the bottom there so a tap on it always arrives.
  const phone = useMediaQuery("(max-width: 639px)");

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      position={phone ? "bottom-center" : "top-right"}
      duration={5000}
      visibleToasts={3}
      richColors
      className="toaster group"
      toastOptions={{
        classNames: {
          toast:
            "group toast group-[.toaster]:bg-background group-[.toaster]:text-foreground group-[.toaster]:border-border group-[.toaster]:shadow-lg",
          description: "group-[.toast]:text-muted-foreground",
          actionButton: "group-[.toast]:bg-primary group-[.toast]:text-primary-foreground",
          cancelButton: "group-[.toast]:bg-muted group-[.toast]:text-muted-foreground",
        },
      }}
      {...props}
    />
  );
};

export { Toaster, toast };
