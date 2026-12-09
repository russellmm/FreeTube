<template>
  <div
    ref="container"
    class="youtubeFallbackPlayer"
  />
</template>

<script setup>
import { onMounted, useTemplateRef } from 'vue'

// YouTube's own player, shown when FreeTube's player can't play a video.
// The <webview> is created here rather than in the template so Vue doesn't try to resolve it as a component.
// The main process only lets it load YouTube's watch page, in its own session,
// and hides everything on that page except the player (see src/main/youtubeFallback.js).

const props = defineProps({
  videoId: {
    type: String,
    required: true
  },
  startTime: {
    type: Number,
    default: 0
  }
})

const container = useTemplateRef('container')

onMounted(async () => {
  await window.ftElectron.prepareYoutubeFallback()

  if (!container.value) {
    return
  }

  const url = new URL('https://www.youtube.com/watch')
  url.searchParams.set('v', props.videoId)
  if (props.startTime > 0) {
    url.searchParams.set('t', `${Math.floor(props.startTime)}s`)
  }

  const webview = document.createElement('webview')
  // the partition has to be set before the src
  webview.setAttribute('partition', 'ytfallback')
  webview.setAttribute('allowfullscreen', '')
  webview.setAttribute('src', url.toString())
  webview.className = 'youtubeFallbackWebview'

  container.value.appendChild(webview)
})
</script>

<style scoped>
.youtubeFallbackPlayer {
  aspect-ratio: 16 / 9;
  background-color: #000;
}

.youtubeFallbackPlayer :deep(.youtubeFallbackWebview) {
  display: flex;
  inline-size: 100%;
  block-size: 100%;
}
</style>
