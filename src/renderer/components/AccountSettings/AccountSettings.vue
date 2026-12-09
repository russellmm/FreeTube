<template>
  <FtSettingsSection :title="$t('Settings.Account Settings.YouTube Account')">
    <p class="account-note">
      {{ $t('Settings.Account Settings.Description') }}
    </p>
    <p
      v-if="status.signedIn"
      class="account-note"
    >
      {{ $t('Settings.Account Settings.Signed in') }}
    </p>
    <FtFlexBox>
      <FtButton
        v-if="!status.signedIn && status.signInRunning"
        label="Finish sign in"
        :disabled="busy"
        @click="finishSignIn"
      />
      <FtButton
        v-if="!status.signedIn && !status.signInRunning"
        label="Sign in with Chrome / Edge"
        :disabled="busy"
        @click="signIn"
      />
      <FtButton
        v-if="!status.signedIn"
        label="Import cookies.txt"
        :disabled="busy"
        @click="importCookies"
      />
      <FtButton
        v-else
        label="Sign out"
        :disabled="busy"
        @click="signOut"
      />
    </FtFlexBox>
    <FtFlexBox v-if="status.signedIn">
      <FtToggleSwitch
        label="Use account for playback and requests"
        compact
        :default-value="status.enabled"
        :disabled="busy"
        @change="setEnabled"
      />
    </FtFlexBox>
    <FtFlexBox>
      <FtToggleSwitch
        :label="$t('Settings.Account Settings.YouTube Player Fallback')"
        :tooltip="$t('Settings.Account Settings.YouTube Player Fallback Tooltip')"
        compact
        :default-value="useYoutubePlayerFallback"
        @change="updateUseYoutubePlayerFallback"
      />
    </FtFlexBox>
    <FtFlexBox v-if="status.signedIn && status.enabled">
      <FtButton
        label="Delete watch history on the YouTube account"
        text-color="var(--text-with-main-color)"
        background-color="var(--primary-color)"
        :disabled="busy"
        @click="showConfirm = true"
      />
    </FtFlexBox>
    <p
      v-if="message"
      class="account-note"
    >
      {{ message }}
    </p>
    <FtPrompt
      v-if="showConfirm"
      label="Permanently delete the entire watch history of the signed in YouTube account?"
      :option-names="['Delete', 'Cancel']"
      :option-values="['delete', 'cancel']"
      @click="handleConfirm"
    />
  </FtSettingsSection>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'

import store from '../../store/index'

import FtSettingsSection from '../FtSettingsSection/FtSettingsSection.vue'
import FtFlexBox from '../ft-flex-box/ft-flex-box.vue'
import FtButton from '../FtButton/FtButton.vue'
import FtToggleSwitch from '../FtToggleSwitch/FtToggleSwitch.vue'
import FtPrompt from '../FtPrompt/FtPrompt.vue'
import { clearLocalAccountWatchHistory } from '../../helpers/api/local'

const status = ref({ enabled: false, signedIn: false })
const useYoutubePlayerFallback = computed(() => store.getters.getUseYoutubePlayerFallback)

function updateUseYoutubePlayerFallback(value) {
  store.dispatch('updateUseYoutubePlayerFallback', value)
}
const busy = ref(false)
const message = ref('')
const showConfirm = ref(false)

onMounted(async () => {
  status.value = await window.ftElectron.accountStatus()
})

async function run(action, clearMessage = true) {
  busy.value = true
  if (clearMessage) message.value = ''
  try {
    return await action()
  } catch (error) {
    console.error(error)
    message.value = `Error: ${error.message}`
  } finally {
    busy.value = false
  }
}

async function signIn() {
  const result = await run(() => window.ftElectron.accountSignIn())
  if (result) applyResult(result)
}

async function finishSignIn() {
  const result = await run(() => window.ftElectron.accountFinishSignIn())
  if (result) applyResult(result)
}

async function importCookies() {
  const result = await run(() => window.ftElectron.accountImportCookies())
  if (result) applyResult(result)
}

function applyResult({ message: resultMessage, ...newStatus }) {
  status.value = newStatus
  message.value = resultMessage ?? ''
}

async function signOut() {
  const result = await run(() => window.ftElectron.accountSignOut())
  if (result) status.value = result
}

async function setEnabled(value) {
  const result = await run(() => window.ftElectron.accountSetEnabled(value))
  if (result) status.value = result
}

async function handleConfirm(value) {
  showConfirm.value = false
  if (value !== 'delete') return

  await run(async () => {
    await clearLocalAccountWatchHistory()
    message.value = 'YouTube watch history deleted.'
  })
}
</script>

<style scoped>
.account-note {
  text-align: center;
  margin-block: 8px;
}
</style>
