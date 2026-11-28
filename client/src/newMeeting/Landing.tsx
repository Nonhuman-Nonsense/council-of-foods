import RotateDevice from "@main/overlay/RotateDevice";
import { useMediaQuery } from 'react-responsive'
import { useNavigate, useOutletContext } from "react-router";
import type { MeetingSetupOutletContext } from "./MeetingSetupShell";
import { useMobile, dvh } from "@/utils";
import { useTranslation } from 'react-i18next';
import { useRouting } from "@/navigation";
import { useCouncilSettings } from "@/settings/councilSettings";
import councilLogo from "@assets/logos/council_logo_white.svg";
import asilomarLogo from "@assets/logos/SOA_PrimaryLogo_WHT.png";

/**
 * Landing Component
 * 
 * The initial entry screen.
 * 
 * Core Logic:
 * - **Device Orientation**: Forces landscape on mobile/tablet via `RotateDevice`.
 * - **Welcome Message**: Displays logo and welcome text.
 * - **Museum mode**: Hides description and go button (setup agent handles the flow).
 */
const Landing: React.FC = () => {
  const { newMeetingPath } = useRouting();
  const { setLastUserEvent } = useOutletContext<MeetingSetupOutletContext>();
  const isPortrait = useMediaQuery({ query: '(orientation: portrait)' })
  const isMobile = useMobile();
  const { capabilities } = useCouncilSettings();
  const { t } = useTranslation();
  const navigate = useNavigate();

  const wrapper: React.CSSProperties = {
    position: "absolute",
    width: "100%",
    height: "100%",
    display: "flex",
    alignItems: "center",
    justifyContent: "center"
  };

  const welcomeStyle: React.CSSProperties = {
    display: "flex",
    flexDirection: "column",
    height: "77%",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: "7%"
  };

  return (
    <div style={wrapper}>
      <div style={welcomeStyle}>

        <div>
          <img style={{ width: `min(95px, 18${dvh})` }} src={councilLogo} alt="Council of Foods logo" />
          <h2 style={{ marginBottom: "-10px", marginTop: isMobile ? "0" : "" }}>{t('landing.welcome')}</h2>
          <h1 style={{ margin: isMobile ? "5px 0 0 0" : "" }}>{t('app.council').toUpperCase()}</h1>
          <p>at</p>
          <a href="https://www.spiritofasilomar.org/"><img style={{ height: `18${dvh}`, minHeight: "54px" }} src={asilomarLogo} alt="The Spirit of Asilomar" /></a>
        </div>

        {isPortrait ?
          <RotateDevice />
          :
          capabilities.browserUi && (
            <div style={{ maxWidth: "470px" }}>
              <p style={{ marginBottom: isMobile ? "10px" : "20px" }}>{t('landing.description')}</p>
              <div>
                <button
                  data-testid="landing-go"
                  onClick={() => {
                    // The agent has no other way to notice this step change: with
                    // the microphone off it cannot be told, and it is not the one
                    // driving the navigation.
                    setLastUserEvent({ type: "setup_started" });
                    navigate(newMeetingPath);
                  }}
                >
                  {t('landing.go')}
                </button>
              </div>
            </div>
          )
        }
      </div>
    </div>
  );
}

export default Landing;
