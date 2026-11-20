import * as js_session from './state/session.js';
import { EVENTS as js_event } from './events/js_eventList.js'
import { js_eventEmitter } from './events/js_eventEmitter';
import { fn_videoStatsEvent } from './events/eventPayloads.js';
import * as js_siteConfig from "./config/js_siteConfig.js";
import * as js_common from './helpers/js_common.js';
import { notifyUnitFieldChanged } from './store/unitStore.js';

const SEC_1 = 1000;

/**
 * Represents a single WebRTC conversation (peer connection).
 */
class CTalk {
  constructor(number, targetVideoTrack, cAndruavStream) {
    this.PeerConnection = window.RTCPeerConnection || window.mozRTCPeerConnection || window.webkitRTCPeerConnection;

    this.isClosed = false;
    this.hasReceivedSdp = false; // Indicates if SDP has been received
    this.number = number; // The peer's ID/number
    this.targetVideoTrack = targetVideoTrack; // The specific video track ID for this conversation
    this.status = "initializing";
    this.startedAt = +new Date();
    this.videoRecording = false; // Not used in provided methods, kept for completeness
    this.parentStream = cAndruavStream; // Reference to the parent AndruavStream instance

    // New properties for frame rate monitoring
    this.m_actualFrameRate = 0; // Stores the latest measured frame rate
    this.frameRateMonitorInterval = null; // Holds the setInterval ID
    this.m_bytesReceived = 0; // Total bytes received from stats
    this._lastBytesReceived = 0; // Previous bytes received for delta calculation

    // Callback functions, initialized to no-op functions
    this.onError = () => { };
    this.onConnect = () => { };
    this.onDisplayVideo = () => { };
    this.onAddStream = () => { }; // Currently unused in provided methods
    this.onRemoveStream = () => { };
    this.onClosing = () => { };
    this.onDisconnected = () => { };



    // Initialize RTCPeerConnection
    this.pc = new this.PeerConnection(cAndruavStream.rtcConfig);
    this.pc.onicecandidate = this._handleIceCandidate.bind(this); // Bind 'this' to the class instance
    this.pc.number = number; // Store number on pc for easy access in callbacks if needed
    this.pc.talk = this; // Self-reference for convenience in pc callbacks
  }

  /**
   * Updates the status of the conversation.
   * @param {string} newStatus - The new status string.
   */
  setStatus(newStatus) {
    this.status = newStatus;
  }

  /**
   * Handles ICE candidate discovery and transmits it to the peer.
   * @param {RTCPeerConnectionIceEvent} event - The ICE candidate event.
   */
  _handleIceCandidate(event) {
    if (!event.candidate) {
      return;
    }
    this.parentStream.transmit(this.number, this.targetVideoTrack, event.candidate);
  }

  /**
   * Disconnects and hangs up the current conversation.
   * @param {boolean} sendToParty - True if a hangup signal should be sent to the remote party.
   */
  hangup(sendToParty) {
    if (this.isClosed) return;

    this.setStatus("closing");
    if (sendToParty) {
      this.parentStream.transmit(this.number, this.targetVideoTrack, {
        hangup: true
      });
    }

    this._stopFrameRateMonitoring(); // Stop monitoring when hanging up
    this.parentStream.closeConversation(this.targetVideoTrack);
  }

  /**
   * Starts periodic monitoring of the video stream's actual frame rate.
   */
  _startFrameRateMonitoring() {
    if (this.frameRateMonitorInterval) {
      return; // Already monitoring
    }
    js_common.fn_console_log(`WEBRTC: Starting frame rate monitoring for ${this.targetVideoTrack}`);
    // Check every second for frame rate updates
    this.frameRateMonitorInterval = setInterval(this._updateFrameRate.bind(this), SEC_1);
  }

  /**
   * Stops the frame rate monitoring.
   */
  _stopFrameRateMonitoring() {
    if (this.frameRateMonitorInterval) {
      js_common.fn_console_log(`WEBRTC: Stopping frame rate monitoring for ${this.targetVideoTrack}`);
      clearInterval(this.frameRateMonitorInterval);
      this.frameRateMonitorInterval = null;
      this.m_actualFrameRate = 0; // Reset frame rate
    }
  }

  /**
   * Fetches WebRTC statistics and updates the actual frame rate.
   */
  async _updateFrameRate() {
    if (!this.pc || this.isClosed) {
      this._stopFrameRateMonitoring();
      return;
    }

    try {
      const stats = await this.pc.getStats();
      let currentFrameRate = 0;
      let trackIdentifier = '';
      stats.forEach(report => {
        // For received video, look for 'inbound-rtp' statistics
        if (report.type === 'inbound-rtp' && report.kind === 'video') {
          // 'framesPerSecond' is commonly available in modern browsers
          if (report.bytesReceived !== undefined) {
            this.m_bytesReceived = report.bytesReceived;
          }
          if (report.trackIdentifier !== undefined) {
            trackIdentifier = report.trackIdentifier;
          }
          if (report.framesPerSecond !== undefined) {
            currentFrameRate = report.framesPerSecond;
          } else if (report.framesDecoded !== undefined && this._lastFramesDecoded !== undefined && this._lastTimestamp !== undefined) {
            const timeDiff = report.timestamp - this._lastTimestamp;
            const frameDiff = report.framesDecoded - this._lastFramesDecoded;
            if (timeDiff > 0) {
              currentFrameRate = (frameDiff / timeDiff) * 1000;
            }
          }
          this._lastFramesDecoded = report.framesDecoded;
          this._lastTimestamp = report.timestamp;
        }
        // If sending video, you might look for 'outbound-rtp'
      });



      this.m_actualFrameRate = currentFrameRate;
      //js_common.fn_console_log(`WEBRTC: ${this.targetVideoTrack} Frame Rate: ${this.m_actualFrameRate.toFixed(2)} FPS`);
      const v_andruavUnit = js_session.fn_getAndruavUnitList().fn_getUnit(this.number);
      if (!v_andruavUnit?.m_Video) return;
      
      const deltaBytes = this.m_bytesReceived - this._lastBytesReceived;
      v_andruavUnit.m_Video.m_total_transfer_bytes += deltaBytes;
      this._lastBytesReceived = this.m_bytesReceived;
      notifyUnitFieldChanged(v_andruavUnit.getPartyID(), 'm_Video.m_total_transfer_bytes');
      js_eventEmitter.fn_dispatch(js_event.EE_onWebRTC_Video_Statistics, fn_videoStatsEvent(v_andruavUnit, this.targetVideoTrack, { fps: currentFrameRate, rx: this.m_bytesReceived }));


    } catch (e) {
      this.parentStream.debugError(`Error getting stats for ${this.targetVideoTrack}: ${e.message}`);
      this._stopFrameRateMonitoring(); // Stop monitoring on error
    }
  }
}

/**
 * Manages WebRTC streams and conversations.
 * Implements a Singleton pattern.
 */
class AndruavStream {
  static instance = null; // Static property to hold the singleton instance

  constructor() {
    if (AndruavStream.instance) {
      return AndruavStream.instance;
    }

    this.conversations = {};

    this.IceCandidate = window.RTCIceCandidate || window.mozRTCIceCandidate;
    this.SessionDescription = window.RTCSessionDescription || window.mozRTCSessionDescription;

    this.rtcConfig = {
      sdpSemantics: "unified-plan",
      iceServers: js_siteConfig.CONST_ICE_SERVERS,
    };

    // Ensure the singleton instance is set
    AndruavStream.instance = this;

    // Subscribe once to EE_andruavSignalling — replaces the old
    // js_session.fn_getAndruavClient() signalling injection.
    this.fn_initSignalling();
  }

  // Subscribe once to the EE_andruavSignalling event. The event payload is
  // { unit, signal }; this unwraps it and invokes the existing handler.
  fn_initSignalling() {
    if (this.m_signallingSubscribed) return;
    js_eventEmitter.fn_subscribe(js_event.EE_andruavSignalling, this, (_me, payload) => {
      this.fn_handleSignalling(payload.unit, payload.signal);
    });
    this.m_signallingSubscribed = true;
  }

  /**
   * Returns the singleton instance of AndruavStream.
   * @returns {AndruavStream} The singleton instance.
   */
  static getInstance() {
    return AndruavStream.instance || new AndruavStream();
  }

  onOrphanDisconnect() {
    // Placeholder for future implementation
  }

  /**
   * Logs a WebRTC error message.
   * @param {string} msg - The error message.
   */
  debugError(msg) {
    js_common.fn_console_log("WebRTC ERROR: %s", msg);
  }

  /**
   * Logs a WebRTC callback message.
   * @param {any} msg - The message to log.
   */
  debugCallback(msg) {
    js_common.fn_console_log("WebRTC: %s", JSON.stringify(msg));
  }

  /**
   * Gets an existing conversation or creates a new one.
   * @param {string} number - The peer's number (used in signalling messages).
   * @param {string} targetVideoTrack - The ID representing the target video track.
   * @returns {CTalk} The CTalk instance for the conversation.
   */
  getConversation(number, targetVideoTrack = "default") {
    // Original logic: use targetVideoTrack as the key for conversations
    let talk = this.conversations[targetVideoTrack];
    if (!talk) {
      talk = new CTalk(number, targetVideoTrack, this);
      talk.setStatus("connecting");
      this.conversations[targetVideoTrack] = talk;
    }
    return talk;
  }

  /**
   * Closes and removes a conversation.
   * @param {string} talkId - The ID of the conversation to close (which is targetVideoTrack).
   */
  closeConversation(talkId) {
    const talk = this.conversations[talkId];
    if (!talk) return;

    talk.isClosed = true;

    // GL-0251/GL-0252 voice chat cleanup: silence the remote audio element
    // and release the local microphone capture if this was a talk session.
    if (talk.audioElement) {
      talk.audioElement.pause();
      talk.audioElement.srcObject = null;
      talk.audioElement = null;
    }
    if (talk.localStream) {
      talk.localStream.getTracks().forEach((track) => track.stop());
      talk.localStream = null;
    }

    talk.onDisconnected(talk);
    talk.pc.close();
    talk.setStatus("closed");

    delete this.conversations[talkId]; // Use delete to remove the property
  }

  /**
   * Handles adding a new media track to a conversation.
   * @param {CTalk} talk - The CTalk instance.
   * @param {MediaStreamTrackEvent} mediaStreamEvent - The media stream track event.
   */
  onAddTrack(talk, mediaStreamEvent) {
    // GL-0251 voice chat: a channel=mic conversation carries only an audio
    // track - no video surface and no frame-rate monitoring for it.
    if (mediaStreamEvent.track.kind === 'audio') {
      js_common.fn_console_log(`WEBRTC: remote audio track on channel ${talk.targetVideoTrack}`);
      const audioElement = document.createElement('audio');
      audioElement.autoplay = true;
      audioElement.srcObject = new MediaStream([mediaStreamEvent.track]);
      talk.audioElement = audioElement;
      audioElement.play().catch((e) => {
        this.debugError(`audio playback for ${talk.targetVideoTrack}: ${e.message}`);
      });
      return;
    }

    const stream = mediaStreamEvent.streams[0];
    js_common.fn_console_log(`WEBRTC: TRACK-muted: ${stream.getVideoTracks()[0]?.muted}`);

    const targetTrackIdNormalized = talk.targetVideoTrack.replace(/ /g, "_").toLowerCase();

    // Chrome specific logic to filter tracks based on ID
    if (window.chrome) {
      const tracksToRemove = stream.getVideoTracks().filter(track =>
        track.id.toLowerCase() !== targetTrackIdNormalized
      );
      tracksToRemove.forEach(track => stream.removeTrack(track));
    }

    talk.stream = stream;
    talk.onDisplayVideo(talk);

    // --- NEW: Start monitoring frame rate after stream is displayed ---
    talk._startFrameRateMonitoring();
    // -----------------------------------------------------------------
  }

  /**
   * Initiates joining a stream/conversation.
   * @param {object} dialConfig - Configuration for the call.
   * @param {string} dialConfig.number - The peer's number.
   * @param {string} [dialConfig.targetVideoTrack] - The target video track ID.
   * @param {function} [dialConfig.onError] - Error callback.
   * @param {function} [dialConfig.onConnect] - Connect callback.
   * @param {function} [dialConfig.onDisplayVideo] - Display video callback.
   * @param {function} [dialConfig.onClosing] - Closing callback.
   * @param {function} [dialConfig.onDisconnected] - Disconnected callback.
   * @param {function} [dialConfig.onOrphanDisconnect] - Orphan disconnect callback.
   * @param {function} [dialConfig.onRemovestream] - Remove stream callback.
   * @param {function} [dialConfig.onFrameRateUpdate] - Callback for frame rate updates.
   * @returns {CTalk} The CTalk instance for the initiated call.
   */
  joinStream(dialConfig) {
    // Signalling is now delivered via the EE_andruavSignalling event; the
    // subscription is set up once in the constructor (fn_initSignalling).
    const conversationKey = dialConfig.targetVideoTrack ?? dialConfig.number;
    let talk = this.conversations[conversationKey];

    // A join request always means "start streaming now", so any leftover conversation that is not
    // actually delivering video is stale and must be dropped - `joinme` is only ever transmitted
    // when a NEW CTalk is created below.
    //
    // Previously only status "connecting" was treated as stale. A talk left in "routing"/"closing"
    // (offer half-negotiated, ICE failed, or the drone tore its side down without us receiving a
    // hangup) was returned untouched, so joinStream() became a silent no-op: every retry did
    // nothing at all and video could not be restarted. The only thing that cleared it was an
    // inbound hangup from the drone (closeConversation deletes the entry) - which is why the
    // stream could only be revived by pressing exit on the Andruav FPV screen.
    const isLive = talk && talk.status === "connected" && !talk.isClosed;
    if (talk && !isLive) {
      talk.setStatus("cancelled");
      // DE-0176: a stale talk can still hold a remote audio element (mic
      // channel) or a local mic capture (spk channel) - closeConversation()
      // is not reached here, so release both before dropping the entry.
      if (talk.audioElement) {
        talk.audioElement.pause();
        talk.audioElement.srcObject = null;
        talk.audioElement = null;
      }
      if (talk.localStream) {
        talk.localStream.getTracks().forEach((track) => track.stop());
        talk.localStream = null;
      }
      try {
        talk.pc.close();
      } catch (ex) {
        // already closed / never opened - nothing to release
      }
      delete this.conversations[conversationKey];
      talk = null;
    }

    // DE-0175: a join on an already connected talk skips the `!talk` block
    // below, so a fresh localStream (a second push-to-talk press on a live
    // spk call) was never added to the connection or stored - the capture
    // kept running after release and the mic light stayed on. Attach the
    // new tracks to the existing senders (replaceTrack needs no
    // renegotiation), store the stream so closeConversation stops it on
    // release, and stop the previous capture so one mic stays live.
    if (talk && dialConfig.localStream && talk.localStream !== dialConfig.localStream) {
      const previousStream = talk.localStream;
      talk.localStream = dialConfig.localStream;
      const attachedTalk = talk;
      // The swap is async: replaceTrack must be awaited so a failure reaches
      // onError and renegotiate does not run on a broken sender.
      (async () => {
        let needsRenegotiation = false;
        try {
          for (const track of attachedTalk.localStream.getTracks()) {
            const sender = attachedTalk.pc.getSenders().find((s) => s.track && s.track.kind === track.kind);
            if (sender) {
              await sender.replaceTrack(track);
            } else {
              attachedTalk.pc.addTrack(track, attachedTalk.localStream);
              needsRenegotiation = true;
            }
          }
        } catch (e) {
          attachedTalk.onError(attachedTalk, e);
          return;
        } finally {
          if (previousStream) {
            previousStream.getTracks().forEach((track) => track.stop());
          }
        }
        // DE-0198: addTrack on a connected call adds a new m-line/sender, so the
        // remote side only gets the audio after a new offer/answer round.
        if (needsRenegotiation) {
          this.renegotiate(attachedTalk);
        }
      })();
    }

    if (!talk) {
      talk = this.getConversation(dialConfig.number, dialConfig.targetVideoTrack);

      talk.onError = dialConfig.onError ?? talk.onError;
      talk.onConnect = dialConfig.onConnect ?? talk.onConnect;
      talk.onDisplayVideo = dialConfig.onDisplayVideo ?? talk.onDisplayVideo;
      talk.onClosing = dialConfig.onClosing ?? talk.onClosing;
      talk.onDisconnected = dialConfig.onDisconnected ?? talk.onDisconnected;
      talk.onOrphanDisconnect = dialConfig.onOrphanDisconnect ?? talk.onOrphanDisconnect;
      talk.onRemoveStream = dialConfig.onRemovestream ?? talk.onRemoveStream;

      // GL-0252: a push-to-talk session adds its captured local audio
      // track before the unit's offer arrives - the answer then carries
      // an audio m-line back to channel=spk.
      talk.localStream = dialConfig.localStream ?? null;
      if (talk.localStream) {
        talk.localStream.getTracks().forEach((track) => {
          talk.pc.addTrack(track, talk.localStream);
        });
      }

      talk.pc.onremovetrack = (event) => talk.onRemoveStream(event);
      talk.pc.ontrack = (mediaStreamEvent) => {
        talk.onConnect(talk);
        this.onAddTrack(talk, mediaStreamEvent);
      };

      if (!talk.isClosed) {
        this.transmit(dialConfig.number, dialConfig.targetVideoTrack, { joinme: true });
      }
    }

    return talk;
  }

  /**
   * GL-0251 push-to-listen: dials the unit microphone on channel=mic.
   * The remote audio track is attached to an audio element in onAddTrack.
   * @param {string} number - The unit's party id.
   * @param {object} [callbacks] - Optional joinStream callbacks.
   * @returns {CTalk} The conversation.
   */
  startListening(number, callbacks = {}) {
    js_common.fn_console_log(`WEBRTC: startListening on channel mic for ${number}`);
    return this.joinStream({
      ...callbacks,
      number: number,
      targetVideoTrack: 'mic',
    });
  }

  /**
   * GL-0251 push-to-listen release: hangs up the mic conversation. The
   * remote audio element is silenced in closeConversation.
   * @param {string} number - The unit's party id (unused, kept for symmetry).
   */
  stopListening(number) { // eslint-disable-line no-unused-vars
    js_common.fn_console_log('WEBRTC: stopListening on channel mic');
    const talk = this.conversations['mic'];
    if (talk) {
      talk.hangup(true);
    }
  }

  /**
   * GL-0252 push-to-talk: captures the GCS microphone and dials the unit
   * speaker on channel=spk. The browser permission prompt resolves or
   * rejects here - on deny nothing is dialed and onError is reported.
   * @param {string} number - The unit's party id.
   * @param {object} [callbacks] - Optional joinStream callbacks; onError
   *   is called with the getUserMedia failure.
   * @returns {Promise<CTalk|null>} The conversation, or null on mic deny.
   */
  async startTalking(number, callbacks = {}) {
    if (!navigator.mediaDevices?.getUserMedia) {
      const e = new Error('getUserMedia is not available in this browser');
      this.debugError(e.message);
      callbacks.onError?.(null, e);
      return null;
    }

    let localStream;
    try {
      localStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      this.debugError(`microphone permission: ${e.message}`);
      callbacks.onError?.(null, e);
      return null;
    }

    js_common.fn_console_log(`WEBRTC: startTalking on channel spk for ${number}`);
    const talk = this.joinStream({
      ...callbacks,
      number: number,
      targetVideoTrack: 'spk',
      localStream: localStream,
    });
    return talk;
  }

  /**
   * GL-0252 push-to-talk release: hangs up and stops the local microphone
   * track (the capture device light goes off).
   * @param {string} number - The unit's party id (unused, kept for symmetry).
   */
  stopTalking(number) { // eslint-disable-line no-unused-vars
    js_common.fn_console_log('WEBRTC: stopTalking on channel spk');
    const talk = this.conversations['spk'];
    if (talk) {
      talk.hangup(true);
    }
  }

  /**
   * Send SDP Call Offers/Answers and ICE Candidates to Peer.
   * @param {string} phone - The destination phone number.
   * @param {string} channel - The conversation channel (which is targetVideoTrack).
   * @param {object} packet - The SDP or ICE candidate packet.
   */
  transmit(phone, channel, packet) {
    if (!packet) return;
    js_common.fn_console_log(`WEBRTC: ${JSON.stringify(packet)}`);

    const message = {
      packet: packet,
      channel: channel,
      id: phone,
      number: js_session.fn_getAndruavWS().partyID,
    };

    js_session.fn_getAndruavFacade().API_WebRTC_Signalling(phone, message);
  }

  /**
   * Handles incoming WebRTC signalling messages (SDP offers/answers, ICE candidates, hangup).
   * This method must be bound to the AndruavStream instance when assigned as a callback.
   * @param {object} andruavUnit - Information about the sending unit.
   * @param {object} p_signal - The signalling packet.
   */
  async fn_handleSignalling(andruavUnit, p_signal) {
    js_common.fn_console_log(`WEBRTC to WEB: ${JSON.stringify(p_signal)}`);

    this.debugCallback(p_signal);

    const talk = this.conversations[p_signal.channel];

    if (!talk || talk.isClosed) return;

    if (p_signal.packet.hangup) {
      return talk.hangup(false);
    }

    if (p_signal.packet.sdp && !talk.hasReceivedSdp) {
      talk.hasReceivedSdp = true;
    }

    if (p_signal.packet.sdp) {
      await this.addSdpOffer(p_signal);
    } else {
      await this.addIceRoute(p_signal);
    }
  }

  /**
   * Adds an SDP offer or answer to the peer connection.
   * @param {object} p_signal - The signalling packet containing SDP.
   */
  async addSdpOffer(p_signal) {
    const talk = this.conversations[p_signal.channel];
    if (!talk) return;

    const pc = talk.pc;
    const sdpType = p_signal.packet.type;

    if (talk[sdpType]) return;
    talk[sdpType] = true;
    talk.dialed = true;

    talk.setStatus("routing");

    try {
      await pc.setRemoteDescription(new this.SessionDescription(p_signal.packet));
      talk.setStatus("connected");
      if (sdpType === "offer") {
        await this.createAnswer(pc, talk);
      }
    } catch (e) {
      this.debugError(e);
      talk.onError(talk, e);
    }
  }

  /**
   * DE-0198: sends a new SDP offer on a connected call after a track was added.
   * The answer is applied by addSdpOffer (the one-answer guard is reset here).
   * @param {CTalk} talk - The CTalk instance.
   */
  async renegotiate(talk) {
    try {
      talk.answer = false;
      const offer = await talk.pc.createOffer();
      await talk.pc.setLocalDescription(offer);
      this.transmit(talk.number, talk.targetVideoTrack, talk.pc.localDescription);
    } catch (e) {
      this.debugError(e);
      talk.onError(talk, e);
    }
  }

  /**
   * Creates and sends an SDP answer.
   * @param {RTCPeerConnection} pc - The RTCPeerConnection instance.
   * @param {CTalk} talk - The CTalk instance.
   */
  async createAnswer(pc, talk) {
    try {
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      this.transmit(talk.number, talk.targetVideoTrack, answer);
    } catch (e) {
      this.debugError(e);
      talk.onError(talk, e);
    }
  }

  /**
   * Adds an ICE candidate to the peer connection.
   * @param {object} p_signal - The signalling packet containing the ICE candidate.
   */
  async addIceRoute(p_signal) {
    try {
      if (!p_signal.packet?.candidate) return;

      const talk = this.conversations[p_signal.channel];
      if (!talk) return;

      const pc = talk.pc;
      await pc.addIceCandidate(new this.IceCandidate(p_signal.packet));
    } catch (e) {
      this.debugError(e);
    }
  }
}

export const js_webrtcstream = AndruavStream.getInstance();