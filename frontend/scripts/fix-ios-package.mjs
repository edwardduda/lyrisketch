import { readFileSync, writeFileSync } from 'node:fs'

const path = new URL('../ios/App/CapApp-SPM/Package.swift', import.meta.url)
const manifest = readFileSync(path, 'utf8')
// Capacitor 8 generates an iOS 26 enum with a Swift 5.9 manifest.
writeFileSync(path, manifest.replace('.iOS(.v26)', '.iOS("26.0")'))
