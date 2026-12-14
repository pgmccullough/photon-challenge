// Photon's Prescribe cards, loaded only in the browser: they sign the prescriber in with Auth0 and keep
// tokens in the page, so there is nothing to render on the server.
import { useEffect, useState, type ComponentType } from "react";

type PhotonModule = typeof import("@photonhealth/react");
type Config = { clientId: string; organization?: string };

function usePhotonModule() {
  const [mod, setMod] = useState<{ react: PhotonModule; tailwind: any } | null>(null);
  useEffect(() => {
    let alive = true;
    Promise.all([
      import("@photonhealth/react"),
      import("@photonhealth/react/tailwind"),
      import("@photonhealth/react/styles.css"),
    ]).then(([react, tw]) => alive && setMod({ react, tailwind: tw.tailwindComponents }));
    return () => {
      alive = false;
    };
  }, []);
  return mod;
}

/** Renders the provider with no cards, so a sign-in that returns to "/" can finish. */
export function PhotonSignInHandler({ config }: { config: Config }) {
  const mod = usePhotonModule();
  if (!mod) return null;
  const { PhotonProvider } = mod.react;
  return <PhotonProvider clientId={config.clientId} environment="neutron" organization={config.organization}>{null}</PhotonProvider>;
}

export function PhotonOrderCard({
  config,
  orderId,
  onSent,
}: {
  config: Config;
  orderId: string;
  onSent: (orderId: string) => void;
}) {
  const mod = usePhotonModule();
  if (!mod) return <p className="text-sm text-slate-500">Loading Prescribe…</p>;
  const { PhotonProvider, PhotonOrder } = mod.react;
  const Order = PhotonOrder as ComponentType<any>;
  return (
    <PhotonProvider
      clientId={config.clientId}
      environment="neutron"
      organization={config.organization}
      components={mod.tailwind}
    >
      <Order order={orderId} fixed onSent={(order: { id: string }) => onSent(order.id)} />
    </PhotonProvider>
  );
}
