import type { Character, ChildAudience, Meeting, Topic } from "@shared/ModelTypes";
import { isSpeakerMessage } from "@shared/ModelTypes";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router";
import FoodsCouncilScene from "./FoodsCouncilScene";
import CouncilOverlays from "./overlays/CouncilOverlays";
import ReplayIntro from "./overlays/ReplayIntro";
import OverlayWrapper from "@main/overlay/OverlayWrapper";
import { replayIntroFacts, replayIntroKindOf, takeReplayIntro } from "./replayIntro";
import { setAudioSuspended } from "@/audio/audioContext";
import Loading from "@main/Loading";
import { useLoadingCaption, type GenerationRetry } from "./loadingCaption";
import Output from "./output/Output";
import ConversationControls from "./ConversationControls";
import HumanInput from "./humanInput/HumanInput";
import { getParticipationPhase } from "./humanInput/participationPhase";
import { useTranslation } from "react-i18next";
import { summaryDocument, summaryLetter } from "@council/protocol/summaryDocument";
import { useCouncilMachine } from "./hooks/useCouncilMachine";
import { getMeeting } from "@api/getMeeting.js";
import { HttpStatusError, isNetworkError } from "@api/http";
import { useCouncilSettings } from "@/settings/councilSettings";
import { z } from "@/zIndexLayers";
import CouncilReplaySession from "./CouncilReplaySession";
import SummaryPrintJob from "./protocol/SummaryPrintJob";
import ButtonBanner from "@/museum/button/ButtonBanner";
import MeetingMetaAgent from "@museum/metaAgent/MeetingMetaAgent";
import type { MetaAgentPhase } from "@museum/metaAgent/useMetaAgent";
import { CHAIR_ID } from "@/prompts/characterSetupBundles";
import { notifyAutoplay } from "@/autoplay/autoplayStore";
import type { SummaryPlaybackState } from "@council/summaryScrollSync";
import { useErrorStore, setUnrecoverableError } from "@main/overlay/errorStore";
import BottomBar from "@main/BottomBar";

interface CouncilProps {
  liveKey: string | null;
  setliveKey: (key: string) => void;
  topic: Topic | null;
  setTopic: (topic: Topic) => void;
  audioContext: React.RefObject<AudioContext | null>;
  currentSpeakerId: string;
  setCurrentSpeakerId: (id: string) => void;
  isPaused: boolean;
  setPaused: (paused: boolean) => void;
}

function Council({
  liveKey,
  setliveKey,
  topic,
  setTopic,
  audioContext,
  currentSpeakerId,
  setCurrentSpeakerId,
  isPaused,
  setPaused,
}: CouncilProps) {

  const { meetingId } = useParams<{ meetingId: string }>();
  const { t, i18n } = useTranslation();
  const { capabilities, printSummariesEnabled } = useCouncilSettings();
  const connectionError = useErrorStore((s) => s.connectionError);

  const navigate = useNavigate();
  const location = useLocation();

  const currentMeetingId = Number(meetingId);

  const [participants, setParticipants] = useState<Character[]>([]);
  const [replayManifest, setReplayManifest] = useState<Meeting | null>(null);
  const [humanName, setHumanName] = useState("");
  const [audience, setAudience] = useState<ChildAudience | null>(null);
  const [agentSpeaking, setAgentSpeaking] = useState(false);
  // Meta-agent lifecycle (inactive | interruption | extension). Stays in Council so it
  // resets on unmount; FoodsCouncilScene and MeetingMetaAgent are the only consumers.
  const [metaAgentPhase, setMetaAgentPhase] = useState<MetaAgentPhase>("inactive");
  const [summaryPlayback, setSummaryPlayback] = useState<SummaryPlaybackState>(null);

  // Someone landing straight on a replay first sees what it is: a hash overlay, so the meeting
  // holds paused under it like under any other. Anywhere it does not belong, the hash goes.
  useEffect(() => {
    if (!meetingId) return;
    const offersIntro = capabilities.replayIntro && !liveKey;
    const kind = offersIntro ? takeReplayIntro(meetingId) : null;
    if (kind) {
      navigate({ hash: `#${kind}` }, { replace: true });
    } else if (!offersIntro && replayIntroKindOf(location.hash)) {
      navigate({ hash: "" }, { replace: true });
    }
  }, [meetingId]);

  // Abort in-flight GET when deps change or on unmount (StrictMode-safe); same pattern as TanStack Query/SWR cancellation.
  useEffect(() => {
    if (!meetingId || !/^\d+$/.test(meetingId)) {
      navigate("/");
      return;
    }

    setHumanName("");
    const ac = new AbortController();
    void (async () => {
      try {
        const meeting = await getMeeting({
          meetingId: currentMeetingId,
          liveKey,
          signal: ac.signal,
        });
        if (ac.signal.aborted) return;
        if (!liveKey) {
          setReplayManifest(meeting);
        }
        setTopic(meeting.topic);
        setParticipants(meeting.characters);
        setAudience(meeting.audience ?? null);
        const storedName = meeting.state?.humanName?.trim();
        if (storedName && storedName.length > 0) {
          setHumanName(storedName);
        }
      } catch (error) {
        if (ac.signal.aborted) return;
        console.error(error);
        const msg =
          error instanceof Error && error.message.trim().length > 0 ? error.message : t("error.message");
        const isNotFound = error instanceof HttpStatusError && error.status === 404;
        // No response even after councilFetch's retries: the visitor's network (or ours) is
        // down, not a bug. Say what to check, and let restarting try this same link again.
        const unreachable = isNetworkError(error);
        setUnrecoverableError({
          message: msg,
          errorKey: error instanceof HttpStatusError ? error.errorKey : undefined,
          source: "Council.loadMeeting",
          cause: error,
          meetingId: currentMeetingId,
          connectionLost: unreachable,
          reloadInPlace: unreachable,
          // Temporarily 'warning' (not 'info') to watch stale meeting link volume for a while.
          severity: isNotFound || unreachable ? "warning" : undefined,
        });
      }
    })();
    return () => ac.abort();
  }, [liveKey, meetingId, currentMeetingId]);

  // Hook Logic
  const { state, actions } = useCouncilMachine({
    currentMeetingId,
    liveKey: liveKey ?? undefined,
    setliveKey,
    replayManifest: liveKey ? null : replayManifest,
    topic,
    participants,
    humanName,
    setHumanName,
    audioContext,
    isPaused,
    setPaused,
    selfHealing: capabilities.selfHealing,
    hasMetaAgent: capabilities.metaAgent,
    setMetaAgentPhase,
    metaAgentPhase,
  });

  const {
    councilState,
    textMessages,
    audioMessages,
    playingNowIndex,
    playNextIndex,
    visibleOverlay,
    meetingElsewhere,
    summary,
    isRaisedHand,
    canGoBack,
    canGoForward,
    canRaiseHand,
    currentSnippetIndex,
    isMuted,
    generationRetry,
  } = state;

  const {
    tryToFindTextAndAudio,
    handleOnFinishedPlaying,
    handleOnSkipBackward,
    handleOnSkipForward,
    handleOnSubmitHumanMessage,
    handleOnAbandonHumanTurn,
    handleOnExtendMeeting,
    handleOnAttemptResume,
    handleOnConcludeMeeting,
    handleHumanNameEntered,
    handleOnRaiseHand,
    declineOverlay,
    setCurrentSnippetIndex,
    toggleMute
  } = actions;

  const loadingPreview = useLoadingPreview();
  const showLoading = loadingPreview != null || (councilState === 'loading' && !connectionError);
  const loadingCaptionText = useLoadingCaption(showLoading, loadingPreview ? loadingPreview.retry : generationRetry);

  // Derive who is performing from playback, then publish `currentSpeakerId` to Main.
  // Forest's always-mounted scene (sibling of Council) uses it for being animation/audio
  // and camera zoom. During meta-agent, chair speaks as `CHAIR_ID` or `""` when idle.
  // Meta-agent session/zoom framing uses `metaAgentPhase` locally — not lifted to Main.
  const derivedCurrentSpeakerId = useMemo(() => {
    if (metaAgentPhase !== "inactive") {
      return agentSpeaking ? CHAIR_ID : "";
    }
    if (councilState === 'loading') return "";
    if (councilState === 'human_input') return humanName;
    if (councilState === 'human_panelist') {
      const pendingMessage = textMessages[playNextIndex];
      return pendingMessage?.type === 'awaiting_human_panelist' ? pendingMessage.speaker : "";
    }
    const activeMessage = textMessages[playingNowIndex];
    // On the summary page only the summary's reader speaks: on the credits, the chair's farewell
    // before them has finished, and nobody's sound should keep playing under them.
    if (councilState === 'summary' && activeMessage?.type !== 'summary') return "";
    if (activeMessage && isSpeakerMessage(activeMessage)) return activeMessage.speaker;
    return "";
  }, [metaAgentPhase, agentSpeaking, councilState, playingNowIndex, textMessages, playNextIndex, humanName]);

  useEffect(() => {
    if (councilState !== 'human_panelist') return;

    const pendingMessage = textMessages[playNextIndex];
    if (pendingMessage?.type !== 'awaiting_human_panelist') {
      const detail = "Internal state mismatch: human_panelist state requires an awaiting_human_panelist message.";
      setUnrecoverableError({
        message: detail,
        technical: true,
        source: "Council.human_panelist_state",
        meetingId: currentMeetingId,
      });
    }
  }, [councilState, textMessages, playNextIndex, currentMeetingId]);

  useEffect(() => {
    setCurrentSpeakerId(derivedCurrentSpeakerId);
  }, [derivedCurrentSpeakerId, setCurrentSpeakerId]);

  useEffect(() => {
    notifyAutoplay({ type: "council-state", state: councilState });
  }, [councilState]);

  useEffect(() => {
    return () => {
      setCurrentSpeakerId("");
      setPaused(false);
      notifyAutoplay({ type: "council-unmounted" });
    };
  }, [setCurrentSpeakerId, setPaused]);

  useEffect(() => {
    if (visibleOverlay !== "summary") {
      setSummaryPlayback(null);
    }
  }, [visibleOverlay]);

  // Derived UI State
  const participationPhase = getParticipationPhase(councilState, textMessages, playingNowIndex);
  // At the end of a meeting ending in a letter, the human is asked to add to the letter the
  // being just announced: the message before the marker is that announcement.
  const letterMarkerIndex = [playNextIndex, playingNowIndex + 1].find(
    (index) => textMessages[index]?.type === "awaiting_letter_addition",
  );
  const letterAuthor = letterMarkerIndex === undefined ? undefined : textMessages[letterMarkerIndex - 1];
  const letterAuthorName = letterAuthor && isSpeakerMessage(letterAuthor)
    ? participants.find((p) => p.id === letterAuthor.speaker)?.name ?? null
    : null;
  // The chair's invitation to a human turn is playing. The button belongs to the
  // imminent human turn during this window, not the meta-agent — see MeetingMetaAgent.
  const invitationPlaying = textMessages[playingNowIndex]?.type === "invitation";
  const isWaitingToInterject = isRaisedHand && councilState !== 'human_input';
  const replayIntroKind = capabilities.replayIntro && !liveKey ? replayIntroKindOf(location.hash) : null;
  const introFacts = useMemo(() => (replayManifest ? replayIntroFacts(replayManifest) : null), [replayManifest]);
  const introOpen = replayIntroKind !== null && introFacts !== null && visibleOverlay === null;
  // Watching closes the intro, then plays once its hash is gone: unpausing while it is still in the
  // URL would only have the hash pause the meeting again. The audio bus wakes inside the click, so
  // the browser lets the sound start on a page nobody touched before.
  const resumeAfterIntro = useRef(false);
  const watchReplay = useCallback(() => {
    setAudioSuspended(audioContext, false);
    resumeAfterIntro.current = true;
    navigate({ hash: "" }, { replace: true });
  }, [audioContext, navigate]);
  useEffect(() => {
    if (resumeAfterIntro.current && !replayIntroKindOf(location.hash)) {
      resumeAfterIntro.current = false;
      setPaused(false);
    }
  }, [location.hash, setPaused]);
  const controlsVisible = !introOpen && (
    councilState === 'playing' ||
    councilState === 'waiting' ||
    (councilState === 'summary' && tryToFindTextAndAudio())
  );

  return (
    <>
      <CouncilReplaySession
        meeting={replayManifest}
        liveKey={liveKey}
        isPaused={isPaused}
        language={i18n.language}
      />
      <FoodsCouncilScene
        participants={participants}
        currentSpeakerId={currentSpeakerId}
        councilState={councilState}
        playingNowIndex={playingNowIndex}
        textMessages={textMessages}
        audioMessages={audioMessages}
        currentSnippetIndex={currentSnippetIndex}
        isPaused={isPaused}
        metaAgentPhase={metaAgentPhase}
        agentSpeaking={agentSpeaking}
      />
      {showLoading && <Loading caption={loadingCaptionText} />}
      {capabilities.metaAgent && liveKey && (
        <MeetingMetaAgent
          liveKey={liveKey}
          language={i18n.language}
          participationPhase={participationPhase}
          invitationPlaying={invitationPlaying}
          metaAgentPhase={metaAgentPhase}
          setMetaAgentPhase={setMetaAgentPhase}
          setAgentSpeaking={setAgentSpeaking}
          onRestartMeeting={() => navigate("/")}
          onExtendMeeting={handleOnExtendMeeting}
          onConcludeMeeting={handleOnConcludeMeeting}
          councilState={councilState}
          topic={topic}
          participants={participants}
          currentSpeakerName={participants.find((p) => p.id === currentSpeakerId)?.name ?? ""}
          humanName={humanName}
          audience={audience}
        />
      )}
      {liveKey && capabilities.printSummary && printSummariesEnabled && (
        <SummaryPrintJob meetingId={currentMeetingId} textMessages={textMessages} />
      )}
      {liveKey && participationPhase !== "off" && (
        <HumanInput
          phase={participationPhase}
          liveKey={liveKey}
          isPanelist={councilState === 'human_panelist'}
          letterAuthorName={letterAuthorName}
          currentSpeakerName={participants.find(p => p.id === currentSpeakerId)?.name || ""}
          onSubmitHumanMessage={handleOnSubmitHumanMessage}
          onAbandonHumanTurn={handleOnAbandonHumanTurn}
        />
      )}
      {/* council-shell: flex column owning the overlay content region + footer.
          Scene / Loading / MeetingMetaAgent / HumanInput stay as full-viewport
          siblings above this shell and are unaffected. */}
      <div className="council-shell" style={{ zIndex: z.routeOverlay }}>
        {/* Dedicated dim backdrop — covers the whole background when a council
            overlay is open. The blur class adds a backdrop-filter blur (same
            technique as Overlay.tsx). Sits below footer and content layers so
            controls and replay banner remain fully visible above it. */}
        {visibleOverlay !== null && (
          <div className="council-shell__backdrop blur" />
        )}

        {/* Main overlay-content region — fills all space above the footer. */}
        <div
          className="council-shell__main"
          style={visibleOverlay !== null ? { pointerEvents: "auto" } : undefined}
        >
          {visibleOverlay !== null && (
            <CouncilOverlays
              overlay={visibleOverlay}
              meetingElsewhere={meetingElsewhere}
              onExtendMeeting={handleOnExtendMeeting}
              onAttemptResume={handleOnAttemptResume}
              onConcludeMeeting={handleOnConcludeMeeting}
              proceedWithHumanName={handleHumanNameEntered}
              onDismiss={declineOverlay}
              summary={{ text: summaryDocument(summary, t), letter: summaryLetter(summary), credits: summary?.type === "credits" }}
              meetingId={currentMeetingId}
              participants={participants}
              audioContext={audioContext}
              summaryPlayback={summaryPlayback}
            />
          )}
        </div>

        {/* Footer — Output and controls in the centre of the bottom bar, the banner
            under them, in the shell's flow, so the overlay region above stops short
            of it. Above the backdrop, so they stay visible while a council overlay is open. */}
        <BottomBar
          placement="footer"
          zIndex={z.councilShellFooter}
          centre={
            <>
              {/* Stays mounted while the meta agent has the floor: unmounting would
                  discard the interrupted message's place, so it is held instead. */}
              <Output
                textMessages={textMessages}
                audioMessages={audioMessages}
                playingNowIndex={playingNowIndex}
                councilState={councilState}
                isMuted={isMuted}
                isPaused={isPaused}
                currentSnippetIndex={currentSnippetIndex}
                setCurrentSnippetIndex={setCurrentSnippetIndex}
                audioContext={audioContext}
                handleOnFinishedPlaying={handleOnFinishedPlaying}
                onSummaryPlaybackChange={setSummaryPlayback}
                held={metaAgentPhase !== "inactive"}
              />
              {controlsVisible && metaAgentPhase === "inactive" && (
                <ConversationControls
                  hidden={!capabilities.browserUi}
                  onSkipBackward={handleOnSkipBackward}
                  onSkipForward={handleOnSkipForward}
                  onRaiseHand={handleOnRaiseHand}
                  isRaisedHand={isRaisedHand}
                  isWaitingToInterject={isWaitingToInterject}
                  isMuted={isMuted}
                  onMuteUnmute={toggleMute}
                  isPaused={isPaused}
                  onPausePlay={() => setPaused(!isPaused)}
                  canGoBack={canGoBack}
                  canGoForward={canGoForward}
                  canRaiseHand={canRaiseHand}
                  onTopOfOverlay={visibleOverlay === "summary" && location.hash === ""}
                  humanName={humanName}
                />
              )}
            </>
          }
          banner={<ButtonBanner />}
        />

        {/* The replay intro covers the footer too, unlike council overlays: nothing has played yet,
            so the paused first subtitle and the replay banner would only talk over it. */}
        {introOpen && replayIntroKind && introFacts && (
          <div className="council-shell__intro blur">
            <OverlayWrapper showX={true} cancelOverlay={watchReplay}>
              <ReplayIntro kind={replayIntroKind} facts={introFacts} onWatch={watchReplay} />
            </OverlayWrapper>
          </div>
        )}
      </div>
    </>
  );
}

export default Council;

// --- TEMPORARY loading preview (?loadingPreview=slow|busy|error) -------------------------------
// Holds the council's spinner on screen with its caption, to judge the copy and placement without
// a provider that is actually failing. "slow" shows the 10 s caption; "busy" and "error" count
// down from 8 s to a retry, then say it is trying again. Remove once the look is settled.
function useLoadingPreview(): { retry: GenerationRetry | null } | null {
  const [preview] = useState((): { retry: GenerationRetry | null } | null => {
    const kind = new URLSearchParams(window.location.search).get("loadingPreview");
    if (kind === "slow") return { retry: null };
    if (kind === "busy" || kind === "error") return { retry: { reason: kind, retryAt: Date.now() + 8_000 } };
    return null;
  });
  return preview;
}
