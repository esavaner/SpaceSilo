Pod::Spec.new do |s|
  s.name = 'StowfinchMediaSync'
  s.version = '1.0.0'
  s.summary = 'Camera Roll access, media hashing and automatic photo backup'
  s.homepage = 'https://github.com/esavaner/SpaceSilo'
  s.license = { :type => 'MIT' }
  s.author = 'Stowfinch'
  s.source = { :git => 'https://github.com/esavaner/SpaceSilo.git' }
  s.platform = :ios, '16.4'
  s.static_framework = true
  s.source_files = '*.swift'
  s.frameworks = 'Photos', 'CryptoKit'
  s.dependency 'ExpoModulesCore'
end
