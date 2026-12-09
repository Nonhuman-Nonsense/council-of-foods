import Lottie from 'react-lottie-player';
import loading from "@assets/animations/loading.json";
import { useMobile } from "@/utils";

/**
 * Loading Component
 *
 * Displays an animated Lottie spinner.
 * Centered vertically with a slight offset for visual balance.
 * An optional caption sits under it, centred on the spinner, for a wait that
 * has gone on long enough to explain.
 */
function Loading({ caption }: { caption?: string | null }): React.ReactElement {

  const isMobile = useMobile();

  return (
    <div style={{ position: "absolute", top: "84%", transform: "translate(0, -50%)" }}>
      <Lottie play loop animationData={loading} style={{ height: isMobile ? "100px" : "150px" }} />
      {caption && (
        <p
          role="status"
          style={{
            position: "absolute",
            top: "100%",
            left: "50%",
            transform: "translateX(-50%)",
            width: "max-content",
            maxWidth: "80vw",
            margin: 0,
            textAlign: "center",
          }}
        >
          {caption}
        </p>
      )}
    </div>
  );
}

export default Loading;
