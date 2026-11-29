'use client';

import {
  Alert,
  Avatar,
  Badge,
  Box,
  Button,
  Chip,
  CircularProgress,
  Divider,
  IconButton,
  List,
  ListItemAvatar,
  ListItemButton,
  ListItemText,
  Paper,
  TextField,
  Tooltip,
  Typography,
  alpha
} from '@mui/material';
import { useCallback, useEffect, useRef, useState } from 'react';

import AttachFileIcon from '@mui/icons-material/AttachFile';
import CloseIcon from '@mui/icons-material/Close';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutline';
import MemoryIcon from '@mui/icons-material/Memory';
import SaveAltIcon from '@mui/icons-material/SaveAlt';
import PersonIcon from '@mui/icons-material/Person';
import SendIcon from '@mui/icons-material/Send';
import { useTheme } from '@mui/material/styles';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { saveTranscript } from '@/lib/chat/saveTranscript';

const POLL_INTERVAL_MS = 5000;

/**
 * Stable id for this installation, used as the owner peer of a registered
 * file. The backend requires at least 8 characters and uses it to decide who
 * may serve the bytes peer-to-peer.
 */
function localPeerId() {
  let id = localStorage.getItem('cudaweb_peer_id');
  if (!id) {
    id = `peer-${crypto.randomUUID()}`;
    localStorage.setItem('cudaweb_peer_id', id);
  }
  return id;
}

export default function MessagesPage() {
  const theme = useTheme();
  const { t } = useTranslation();

  const [conversations, setConversations] = useState([]);
  const [peerError, setPeerError] = useState(null);
  const [orgError, setOrgError] = useState(null);
  const [socketUrl, setSocketUrl] = useState(null);
  const [onlineUserIds, setOnlineUserIds] = useState([]);
  const [active, setActive] = useState(null); // { peerNodeId, id, peerName, reachable }
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState('');
  const [attachments, setAttachments] = useState([]);
  const [sending, setSending] = useState(false);
  const [askingModel, setAskingModel] = useState(false);
  const [loading, setLoading] = useState(true);
  // Live-delivery status for the internet transport. Without this the socket
  // could close silently: REST kept working, so messages still appeared on the
  // next refresh and presence simply went blank, with nothing on screen to say
  // the live connection had gone.
  const [liveStatus, setLiveStatus] = useState('idle'); // idle | connecting | live | retrying | blocked
  const [liveReason, setLiveReason] = useState(null);

  /**
   * Actually fetch an attachment somebody sent.
   *
   * This used to resolve which peer held the bytes, say "Fetching…" and stop
   * there - so clicking an attachment reported success and produced no file.
   * Resolving first is still right (it is what reports honestly that nobody
   * holding a copy is online), but it is a step, not the destination.
   *
   * What arrives is both handed to the browser and filed under File
   * Management, because an attachment is exactly the kind of thing somebody
   * goes looking for a week later.
   */
  const fetchAttachment = async (a) => {
    const token = localStorage.getItem('auth_token') || localStorage.getItem('token') || '';
    const auth = token ? { Authorization: `Bearer ${token}` } : {};
    try {
      const located = await fetch(
        `/api/messages/org?action=resolve-attachment&attachmentId=${encodeURIComponent(
          a.id
        )}&peerId=${encodeURIComponent(localPeerId())}`,
        { headers: auth }
      );
      const d = await located.json().catch(() => ({}));
      if (!located.ok) throw new Error(d.error || `Could not locate ${a.name}`);
      const source = (d.sources || []).find((x) => x.type === 'p2p');
      if (!source) {
        throw new Error(
          `No machine holding ${a.name} is online right now. Attachments transfer ` +
            'directly between machines, so the sender needs to be reachable.'
        );
      }

      toast.info(`Fetching ${a.name} from ${source.peer_id}…`);
      const res = await fetch(`/api/files/fetch?fileId=${encodeURIComponent(a.id)}`, {
        headers: auth
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || err.message || `Could not fetch ${a.name}`);
      }
      const blob = await res.blob();

      const form = new FormData();
      form.append('source', 'messages');
      form.append('name', a.name || 'attachment');
      form.append('file', blob, a.name || 'attachment');
      fetch('/api/library', { method: 'POST', body: form }).catch(() => {
        /* the browser copy below is the one that matters */
      });

      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = a.name || 'attachment';
      link.click();
      URL.revokeObjectURL(url);
      toast.success(`${a.name} saved — also in File Management`);
    } catch (err) {
      toast.error(err.message);
    }
  };

  /**
   * This conversation as a text file.
   *
   * Includes what the model said as well as what people did: an answer asked
   * for in the middle of a thread is part of that thread, and a transcript
   * that quietly dropped it would misrepresent the conversation.
   */
  const saveConversation = () => {
    if (!active || !messages.length) {
      toast.error('There is nothing in this conversation yet');
      return;
    }
    const { name } = saveTranscript({
      title: `Messages with ${active.peerName || 'peer'}`,
      entries: messages,
      format: (m) => {
        const parts = [m.body || ''];
        if (m.attachments?.length) {
          parts.push(`Files: ${m.attachments.map((a) => a.name).join(', ')}`);
        }
        return {
          who: m.modelName || (m.direction === 'out' ? 'You' : active.peerName || 'Them'),
          at: m.createAt || m.createdAt,
          text: parts.filter(Boolean).join('\n\n'),
          note: m.status === 'failed' ? 'this message failed to send' : null
        };
      }
    });
    toast.success(`Saved ${name}`);
  };
  const fileInputRef = useRef(null);
  const bottomRef = useRef(null);
  const retryRef = useRef({ attempt: 0, timer: null });

  const loadConversations = useCallback(async () => {
    try {
      // Two transports, listed together. LAN peers come from the cudawebDC
      // coordinator and are reached directly; org members come from alphaweb
      // over an outbound TLS connection. A member who is both appears once,
      // preferring the LAN entry because a direct link is faster and does not
      // leave the building.
      const token = localStorage.getItem('auth_token') || localStorage.getItem('token') || '';
      const [lanRes, orgRes] = await Promise.all([
        fetch('/api/messages'),
        fetch('/api/messages/org', { headers: token ? { Authorization: `Bearer ${token}` } : {} }).catch(
          () => null
        )
      ]);

      const lan = await lanRes.json();
      if (!lanRes.ok) throw new Error(lan.error || 'Failed to load conversations');

      const lanList = (lan.conversations || []).map(c => ({ ...c, transport: 'lan' }));
      setPeerError(lan.peerError || null);

      let orgList = [];
      if (orgRes) {
        const org = await orgRes.json().catch(() => ({}));
        setOrgError(org.error || null);
        setSocketUrl(org.socketUrl || null);
        orgList = (org.conversations || []).map(c => ({
          ...c,
          peerNodeId: `aw:${c.id}`,
          peerName: c.name || `Member ${c.peerUserId ?? ''}`.trim(),
          reachable: true,
          transport: 'internet'
        }));
      }

      // Internet conversations lead: that is the transport messaging is built
      // on. LAN peers follow as the local-network shortcut, and a member who
      // appears on both is shown once, as the internet entry, because that is
      // the one that works from anywhere.
      const seen = new Set(orgList.map(c => (c.peerName || '').toLowerCase()));
      setConversations([...orgList, ...lanList.filter(c => !seen.has((c.peerName || '').toLowerCase()))]);
    } catch (err) {
      setPeerError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadThread = useCallback(async (conversationId, transport = 'lan') => {
    if (!conversationId) {
      setMessages([]);
      return;
    }
    try {
      let data;
      if (transport === 'internet') {
        const token = localStorage.getItem('auth_token') || localStorage.getItem('token') || '';
        const res = await fetch(`/api/messages/org?conversationId=${encodeURIComponent(conversationId)}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {}
        });
        data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to load messages');
      } else {
        const res = await fetch(`/api/messages/${conversationId}`);
        data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to load messages');
      }
      setMessages(data.messages || []);
    } catch (err) {
      toast.error(err.message);
    }
  }, []);

  useEffect(() => {
    loadConversations();
    const timer = setInterval(loadConversations, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [loadConversations]);

  useEffect(() => {
    if (!active?.id) return undefined;
    loadThread(active.id, active.transport);
    const timer = setInterval(() => loadThread(active.id, active.transport), POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [active?.id, active?.transport, loadThread]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  // Presence and live delivery for the internet transport.
  //
  // This is an OUTBOUND connection - the client dials alphaweb, nothing
  // listens here. The organization is derived from the JWT server side, so
  // being signed in is what makes a member visible to their org, and a client
  // cannot ask to see an organization it does not belong to.
  useEffect(() => {
    if (!socketUrl) {
      setLiveStatus('idle');
      setLiveReason(null);
      return undefined;
    }

    let socket = null;
    let cancelled = false;
    retryRef.current.attempt = 0;

    const handleMessage = event => {
      let payload;
      try {
        payload = JSON.parse(event.data);
      } catch (_) {
        return;
      }

      // Event names and envelope come straight from the backend's hub.publish
      // calls: every event is { type, data }.
      const data = payload.data || {};

      switch (payload.type) {
        case 'presence.snapshot':
          setOnlineUserIds(Array.isArray(data.user_ids) ? data.user_ids : []);
          break;

        case 'presence.changed':
          setOnlineUserIds(prev => {
            const others = prev.filter(id => String(id) !== String(data.user_id));
            return data.online ? [...others, data.user_id] : others;
          });
          break;

        case 'message.created':
          // Refresh the list so unread counts and previews move, and the open
          // thread if this belongs to it.
          loadConversations();
          if (active?.transport === 'internet' && String(data.conversation_id) === String(active.id)) {
            loadThread(active.id, 'internet');
          }
          break;

        case 'conversation.read':
          loadConversations();
          break;

        default:
          break;
      }
    };

    // The backend closes with a code in the application range when it refuses
    // the connection, and the reason travels with it. These three are
    // permanent for the current token - retrying cannot help, so say what is
    // wrong instead of reconnecting in a loop.
    const permanent = {
      4401: 'Your session has expired. Sign in again to see people online.',
      4403: 'You are no longer a member of this organization.',
      4404: 'Your account is not part of an organization yet.'
    };

    const connect = () => {
      if (cancelled) return;
      setLiveStatus(retryRef.current.attempt === 0 ? 'connecting' : 'retrying');
      try {
        socket = new WebSocket(socketUrl);
      } catch (_) {
        scheduleRetry();
        return;
      }

      socket.onopen = () => {
        if (cancelled) return;
        retryRef.current.attempt = 0;
        setLiveStatus('live');
        setLiveReason(null);
      };

      socket.onmessage = handleMessage;

      socket.onclose = event => {
        if (cancelled) return;
        const stated = permanent[event.code];
        if (stated) {
          setLiveStatus('blocked');
          setLiveReason(stated);
          return;
        }
        scheduleRetry();
      };

      // onerror always precedes onclose, so leave the decision to onclose and
      // avoid reporting one failure twice.
      socket.onerror = () => {};
    };

    const scheduleRetry = () => {
      if (cancelled) return;
      const attempt = (retryRef.current.attempt += 1);
      if (attempt > 6) {
        setLiveStatus('blocked');
        setLiveReason('Live delivery is offline. Messages will still arrive when the list refreshes.');
        return;
      }
      setLiveStatus('retrying');
      setLiveReason(null);
      // 1s, 2s, 4s ... capped at 30s.
      const delay = Math.min(1000 * 2 ** (attempt - 1), 30000);
      retryRef.current.timer = setTimeout(connect, delay);
    };

    connect();

    return () => {
      cancelled = true;
      if (retryRef.current.timer) {
        clearTimeout(retryRef.current.timer);
        retryRef.current.timer = null;
      }
      try {
        if (socket) socket.close();
      } catch (_) {
        /* already closing */
      }
    };
  }, [socketUrl, active?.id, active?.transport, loadConversations, loadThread]);

  const handleAttach = event => {
    const picked = Array.from(event.target.files || []);
    if (picked.length) {
      setAttachments(prev => [...prev, ...picked.map(f => ({ file: f, name: f.name, size: f.size }))]);
    }
    event.target.value = '';
  };

  const handleSend = async () => {
    if (!active) return;
    if (!draft.trim() && attachments.length === 0) return;

    setSending(true);
    try {
      // The conversation decides the route: a LAN peer is reached directly,
      // an org member goes out over TLS to alphaweb. Neither path opens a
      // port on this machine.
      const token = localStorage.getItem('auth_token') || localStorage.getItem('token') || '';
      // Over the internet an attachment takes three steps, in this order:
      // register metadata to get a file id, send the message referencing it,
      // then relay the bytes against the attachment id the message came back
      // with. The bytes cannot go first - the attachment does not exist until
      // the message does.
      let fileIds = [];
      if (active.transport === 'internet' && attachments.length > 0) {
        for (const attachment of attachments) {
          const buffer = await attachment.file.arrayBuffer();
          const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
          const contentHash = Array.from(new Uint8Array(hashBuffer))
            .map(b => b.toString(16).padStart(2, '0'))
            .join('');

          const reg = await fetch('/api/messages/org', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(token ? { Authorization: `Bearer ${token}` } : {})
            },
            body: JSON.stringify({
              action: 'register-file',
              filename: attachment.name,
              size: attachment.size,
              contentType: attachment.file.type,
              contentHash,
              peerId: localPeerId()
            })
          });
          const regData = await reg.json().catch(() => ({}));
          if (!reg.ok) throw new Error(regData.error || `Could not attach ${attachment.name}`);
          fileIds.push(regData.file.id);
        }
      }

      const res =
        active.transport === 'internet'
          ? await fetch('/api/messages/org', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {})
              },
              body: JSON.stringify({ conversationId: active.id, content: draft, fileIds })
            })
          : await fetch('/api/messages', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                peerNodeId: active.peerNodeId,
                body: draft,
                attachments: attachments.map(a => ({ name: a.name, size: a.size }))
              })
            });
      const data = await res.json();

      // A failed delivery still produced a stored message; show the thread
      // either way so the failure is visible rather than silently dropped.
      setDraft('');
      setAttachments([]);
      await loadConversations();
      if (active.transport === 'internet') {
        // Nothing to upload: attachment bytes stay on this machine and are
        // served peer to peer when a recipient asks for them. The control
        // plane was told the filename, size and hash when the file was
        // registered, which is all a recipient needs to come and find them.
        await loadThread(active.id, 'internet');
      } else if (data.message?.conversationId) {
        setActive(prev => ({ ...prev, id: data.message.conversationId }));
        await loadThread(data.message.conversationId, 'lan');
      }
      if (!res.ok) toast.error(data.error || 'Message could not be delivered');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSending(false);
    }
  };

  /**
   * Hand the composer contents to the cudawebDC model that is currently
   * loaded, rather than to the peer.
   */
  const handleAskModel = async () => {
    if (!draft.trim() && attachments.length === 0) {
      toast.error(t('messages.nothingToAsk', { defaultValue: 'Type something to ask the model' }));
      return;
    }
    setAskingModel(true);
    try {
      // The documents endpoint stores one file per request (`file`, singular)
      // and returns that document, so attachments are uploaded one at a time
      // and their ids collected for the chat call.
      const documentIds = [];
      for (const attachment of attachments) {
        const form = new FormData();
        form.append('file', attachment.file);
        const upload = await fetch('/api/cudawebdc/documents', { method: 'POST', body: form });
        const uploaded = await upload.json();
        if (!upload.ok) {
          throw new Error(uploaded.error || `Could not attach ${attachment.name}`);
        }
        if (uploaded.id) documentIds.push(uploaded.id);
      }

      const res = await fetch('/api/cudawebdc/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: draft }],
          documentIds
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'The cudawebDC model did not answer');

      const answer = data.text || '';
      setMessages(prev => [
        ...prev,
        {
          id: `local-model-${Date.now()}`,
          direction: 'in',
          body: answer,
          status: 'sent',
          modelName: 'cudawebDC',
          attachments: [],
          createAt: new Date().toISOString()
        }
      ]);
      setDraft('');
      setAttachments([]);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setAskingModel(false);
    }
  };

  return (
    <Box sx={{ display: 'flex', height: '100%', overflow: 'hidden' }}>
      {/* Conversation list */}
      <Paper
        variant="outlined"
        sx={{ width: 300, flexShrink: 0, display: 'flex', flexDirection: 'column', borderRadius: 0 }}
      >
        <Box sx={{ p: 2, pb: 1 }}>
          <Typography
            component="h2"
            sx={{ fontSize: '0.6875rem', fontWeight: 600, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'text.secondary' }}>
            {t('messages.conversations', { defaultValue: 'Conversations' })}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {t('messages.subtitle', { defaultValue: 'Direct messages between machines in your organization' })}
          </Typography>
        </Box>
        <Divider />
        {!peerError && (
          <Typography variant="caption" color="success.main" sx={{ px: 2, py: 0.5, display: 'block' }}>
            {t('messages.lanAvailable', { defaultValue: 'Local network peers available' })}
          </Typography>
        )}
        {/*
          Live delivery, reported the same quiet way as LAN availability rather
          than as a page-level alert. A dropped socket is worth knowing about -
          it is the difference between messages arriving as they are sent and
          arriving only when the list refreshes - but it is not a reason to
          shout, and 'connecting' is the ordinary first second of every visit.
        */}
        {liveStatus === 'blocked' && (
          <Typography variant="caption" color="warning.main" sx={{ px: 2, py: 0.5, display: 'block' }}>
            {liveReason ||
              t('messages.liveOffline', { defaultValue: 'Live delivery is offline.' })}
          </Typography>
        )}
        {liveStatus === 'retrying' && (
          <Typography variant="caption" color="text.secondary" sx={{ px: 2, py: 0.5, display: 'block' }}>
            {t('messages.liveRetrying', { defaultValue: 'Reconnecting live delivery...' })}
          </Typography>
        )}
        {loading ? (
          <Box sx={{ p: 3, textAlign: 'center' }}>
            <CircularProgress size={22} />
          </Box>
        ) : (
          <List dense sx={{ overflowY: 'auto', flex: 1 }}>
            {conversations.length === 0 && (
              <Box sx={{ p: 2 }}>
                <Typography variant="body2" color="text.secondary">
                  {orgError
                    ? t('messages.signInToMessage', {
                        defaultValue: 'Sign in to message people in your organization.'
                      })
                    : t('messages.noConversations', {
                        defaultValue: 'No conversations yet. Members of your organization will appear here.'
                      })}
                </Typography>
              </Box>
            )}
            {conversations.map(c => (
              <ListItemButton
                key={c.peerNodeId}
                selected={active?.peerNodeId === c.peerNodeId}
                onClick={() => setActive(c)}
              >
                <ListItemAvatar>
                  <Badge color="error" badgeContent={c.unreadCount || 0} invisible={!c.unreadCount}>
                    <Avatar sx={{ bgcolor: c.reachable ? 'primary.main' : 'action.disabledBackground' }}>
                      <PersonIcon fontSize="small" />
                    </Avatar>
                  </Badge>
                </ListItemAvatar>
                <ListItemText
                  primary={c.peerName}
                  secondary={
                    c.lastMessage ||
                    (c.transport === 'internet'
                      ? t('messages.internetPeer', { defaultValue: 'Organization · internet' })
                      : c.reachable
                      ? t('messages.lanPeer', { defaultValue: 'Local network · direct' })
                      : t('messages.notReachable', { defaultValue: 'Not reachable' }))
                  }
                  primaryTypographyProps={{ noWrap: true }}
                  secondaryTypographyProps={{ noWrap: true, variant: 'caption' }}
                />
              </ListItemButton>
            ))}
          </List>
        )}
      </Paper>

      {/* Thread */}
      <Box sx={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        {/*
          Messaging is an internet feature. cudawebDC is the optional LAN
          shortcut, so a coordinator that is not running is the ordinary state
          for most people and must not be reported as a problem - it was the
          first thing shown when opening Messages, which read as though
          messaging itself were broken. Only a genuine internet-side problem
          gets an alert; LAN availability is a quiet line in the sidebar.
        */}
        {orgError && (
          <Alert severity="info" icon={<ErrorOutlineIcon />} sx={{ borderRadius: 0 }}>
            {orgError}
          </Alert>
        )}

        {!active ? (
          <Box sx={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Typography color="text.secondary">
              {t('messages.selectPeer', { defaultValue: 'Select a peer to start a conversation' })}
            </Typography>
          </Box>
        ) : (
          <>
            <Box
              sx={{
                px: 2,
                py: 1.5,
                borderBottom: 1,
                borderColor: 'divider',
                display: 'flex',
                alignItems: 'flex-start',
                gap: 1
              }}
            >
              <Box sx={{ minWidth: 0, flexGrow: 1 }}>
              <Typography variant="subtitle1">{active.peerName}</Typography>
              <Typography variant="caption" color={active.reachable ? 'success.main' : 'text.secondary'}>
                {active.transport === 'internet'
                  ? t('messages.viaInternet', { defaultValue: 'Over the internet, via your organization' })
                  : active.reachable
                  ? active.peerAddress
                  : t('messages.unreachable', {
                      defaultValue: 'Not currently reachable - messages will fail until this node is online'
                    })}
              </Typography>
              </Box>
              <Tooltip title="Save this conversation as a text file">
                <span>
                  <Button
                    size="small"
                    startIcon={<SaveAltIcon />}
                    onClick={saveConversation}
                    disabled={messages.length === 0}
                    sx={{ flexShrink: 0 }}
                  >
                    Save chat
                  </Button>
                </span>
              </Tooltip>
            </Box>

            <Box sx={{ flex: 1, overflowY: 'auto', p: 2 }}>
              {messages.map(m => (
                <Box
                  key={m.id}
                  sx={{
                    display: 'flex',
                    justifyContent: m.direction === 'out' ? 'flex-end' : 'flex-start',
                    mb: 1.5
                  }}
                >
                  <Paper
                    variant="outlined"
                    sx={{
                      p: 1.25,
                      maxWidth: '72%',
                      bgcolor:
                        m.direction === 'out'
                          ? alpha(theme.palette.primary.main, 0.12)
                          : theme.palette.background.paper,
                      borderColor: m.status === 'failed' ? 'error.main' : 'divider'
                    }}
                  >
                    {m.modelName && (
                      <Chip size="small" icon={<MemoryIcon />} label={m.modelName} sx={{ mb: 0.5 }} />
                    )}
                    <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>
                      {m.body}
                    </Typography>
                    {(m.attachments || []).map(a => (
                      <Chip
                        key={a.id || a.name}
                        size="small"
                        label={a.size ? `${a.name} (${(a.size / 1024 / 1024).toFixed(1)} MB)` : a.name}
                        sx={{ mt: 0.5, mr: 0.5 }}
                        // Bytes live on the sender's machine, not on a
                        // server. Resolving returns the peers that hold a copy
                        // plus a short-lived ticket; the fetch then goes
                        // straight to one of them. If none is reachable the
                        // attachment cannot be retrieved, and that is what the
                        // message says - there is no server-side copy to fall
                        // back to and pretending otherwise would be a lie.
                        onClick={a.id ? () => fetchAttachment(a) : undefined}
                      />
                    ))}
                    {m.status === 'failed' && (
                      <Typography variant="caption" color="error" display="block" sx={{ mt: 0.5 }}>
                        {m.error || 'Delivery failed'}
                      </Typography>
                    )}
                  </Paper>
                </Box>
              ))}
              <div ref={bottomRef} />
            </Box>

            {/* Composer */}
            <Box sx={{ p: 1.5, borderTop: 1, borderColor: 'divider' }}>
              {attachments.length > 0 && (
                <Box sx={{ mb: 1, display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                  {attachments.map((a, i) => (
                    <Chip
                      key={`${a.name}-${i}`}
                      size="small"
                      label={a.name}
                      onDelete={() => setAttachments(prev => prev.filter((_, idx) => idx !== i))}
                      deleteIcon={<CloseIcon />}
                    />
                  ))}
                </Box>
              )}
              <Box sx={{ display: 'flex', alignItems: 'flex-end', gap: 1 }}>
                <input ref={fileInputRef} type="file" multiple hidden onChange={handleAttach} />
                <Tooltip title={t('messages.attach', { defaultValue: 'Attach files' })}>
                  <IconButton onClick={() => fileInputRef.current?.click()}>
                    <AttachFileIcon />
                  </IconButton>
                </Tooltip>
                <TextField
                  fullWidth
                  multiline
                  maxRows={6}
                  size="small"
                  value={draft}
                  onChange={e => setDraft(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleSend();
                    }
                  }}
                  placeholder={t('messages.placeholder', { defaultValue: 'Write a message…' })}
                />
                <Button
                  variant="contained"
                  onClick={handleSend}
                  disabled={sending || (!draft.trim() && attachments.length === 0)}
                  startIcon={sending ? <CircularProgress size={16} /> : <SendIcon />}
                >
                  {t('messages.send', { defaultValue: 'Send' })}
                </Button>
                <Tooltip
                  title={t('messages.askModelTip', {
                    defaultValue: 'Send this to the cudawebDC model that is currently loaded, with any attachments'
                  })}
                >
                  <span>
                    <Button
                      variant="outlined"
                      onClick={handleAskModel}
                      disabled={askingModel}
                      startIcon={askingModel ? <CircularProgress size={16} /> : <MemoryIcon />}
                    >
                      {t('messages.askModel', { defaultValue: 'Ask model' })}
                    </Button>
                  </span>
                </Tooltip>
              </Box>
            </Box>
          </>
        )}
      </Box>
    </Box>
  );
}
