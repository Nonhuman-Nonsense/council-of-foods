import Lottie from 'react-lottie-player';
import loading from "@assets/animations/loading.json";
import { useMobile } from "@/utils";

/**
 * Loading Component
 *
 * Displays an animated Lottie spinner.
 * Centered vertically with a slight offset for visual balance.
 * An optional caption sits under it, centred on the spinner, for a wait that
 * has gone on long enough to explain. It speaks as the app, not as a being: small
 * and dimmed like the replay banner, in a rounded box the subtitles do not have.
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
            // Just below the rings, which fill the middle of the animation's box: measured from
            // the box's edge it would sit far off, and leave the screen in a short window.
            top: isMobile ? "84%" : "90%",
            left: "50%",
            transform: "translateX(-50%)",
            width: "max-content",
            maxWidth: isMobile ? "85vw" : "70vw",
            margin: 0,
            fontFamily: "Arial, sans-serif",
            fontSize: isMobile ? "13px" : "15px",
            // The countdown's digits keep their width, so the box does not twitch every second.
            fontVariantNumeric: "tabular-nums",
            color: "rgba(255, 255, 255, 0.75)",
            backgroundColor: "rgba(0, 0, 0, 0.6)",
            borderRadius: "19px",
            lineHeight: 1.2,
            padding: isMobile ? "4px 14px" : "7px 18px",
          }}
        >
          {caption}
        </p>
      )}
    </div>
  );
}

export default Loading;
