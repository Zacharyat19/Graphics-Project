# Ray Tracing Harmonic Functions

Intro to Computer Graphics final project by Zachary Taylor, Aubrey Koch and Yu-Cheng Liu.

We are implementing **Harnack tracing** from *Ray Tracing Harmonic Functions* (Gillespie, Yang, Botsch, Crane, SIGGRAPH 2024) in C++ and OpenGL. All ray tracing runs in a GLSL fragment shader drawn on a full-screen quad. We compare it against a fixed-step ray marching baseline.

## Scope

- Two scenes:
  1. **Spherical harmonics:** level sets of the harmonic polynomial `x²y − yz²` inside the unit ball.
  2. **Nonplanar polygons:** the smooth surface spanning a closed 3D loop, rendered as the 2π level set of the loop's solid angle.
- Two tracers:
  - **Harnack tracing:** the paper's Algorithm 1, plus Algorithm 2 for angle-valued functions like the solid angle.
  - **Fixed-step ray marching:** the baseline.
- A comparison of the two on frame time, average steps per pixel and missing surface (holes), checked against the authors' released shaders.

## Features

Working now:

- Ray tracing in the fragment shader: one ray per pixel, built from the camera's inverse view-projection matrix.
- **Spherical harmonic scene:** the level set `x²y − yz² = 0`, with rays clipped to the unit ball.
- **Harnack tracing** (the paper's Algorithm 1): steps by the largest distance guaranteed not to cross the surface.
- **Fixed-step ray marching** (baseline): steps by `eta`, detects a sign change in either direction, then refines the hit with bisection.
- **M key** to switch between the two tracers.
- Step size (`eta`) adjustable with the arrow keys, to show the trade-off between speed and holes.
- Lambert + ambient shading with normals from the function's gradient, lit from both sides.
- Orbit camera: drag to rotate, Ctrl-drag to pan, scroll to zoom.

Planned:

- Side-by-side comparison of Harnack and fixed-step on the spherical harmonic scene.
- The nonplanar polygon scene: solid angle, Algorithm 2 (angle-valued Harnack tracing) and Biot–Savart normals.
- A heatmap mode that colors each pixel by its step count.
- On-GPU measurements: frame time from timer queries, and average steps per pixel.
- Stretch goals: over-stepping acceleration, a comparison of stopping conditions, and more of the paper's scenes (polygons with holes, knots, point clouds, gyroid).

## Steps

1. **Setup** (done): full-screen quad, camera uniforms, one ray per pixel.
2. **Baseline** (done): a fixed-step marcher with bisection and shading, tested on a sphere.
3. **Harnack tracing** (in progress): Algorithm 1 on the spherical harmonic scene is working; the comparison with fixed-step is next.
4. **Nonplanar polygons:** solid angle, Algorithm 2, Biot–Savart normals.
5. **Measurements:** timings, step counts, heatmap, comparison with the authors' shaders.
6. **Write-up and presentation.**

## How it works

The C++ program draws a single quad that covers the window, so the fragment shader runs once for every pixel. For each pixel, `shaders/raytrace.frag`:

1. **Builds a ray.** The pixel's screen position is unprojected through the inverse view-projection matrix at the near and far planes, giving the ray's origin and direction.
2. **Clips the ray to the unit ball.** Solving `|origin + t·dir| = 1` gives where the ray enters (`tMin`) and leaves (`tMax`) the ball. Rays that miss the ball are drawn black.
3. **Finds where the ray hits the surface** `f(x) = F_STAR`, using the selected method:
   - **Harnack tracing:** at each point, Harnack's inequality gives a step size `rho` that cannot cross the surface, using `R(x) = 1.25 − |x|` (how far the bound holds) and `C = −0.7518` (a lower bound on `f` in that region). Steps get smaller near the surface, and the ray stops when `|f − F_STAR| ≤ EPSILON · |∇f|`, about `EPSILON` away from it.
   - **Fixed-step marching:** steps by `eta` until `f − F_STAR` changes sign, then bisection narrows down the exact hit.
4. **Shades the hit.** The gradient of `f` at the hit point gives the surface normal, flipped to face the camera so surfaces are lit from both sides. Brightness is `0.3` ambient plus `0.7` times how directly the normal faces a fixed light (`max(dot(n, l), 0)`).

Pixels whose ray never reaches the surface are drawn black. No mesh is stored anywhere: changing `f` changes the shape.

### The current scene

`f(x, y, z) = x²y − yz²` is a harmonic function (its second derivatives sum to zero), which Harnack tracing requires. It factors as `y · (x − z) · (x + z)`, so the level `f = 0` is three planes through the origin (`y = 0`, `x = z`, `x = −z`). Clipped to the unit ball, they appear as three discs crossing at the center. Other levels (changing `F_STAR` in the shader) give curved, saddle-like sheets.

### Known behavior

- **Fixed-step marching skips the seams.** Near the lines where two discs meet, a ray can cross two planes within one step. The two sign changes cancel, so both planes are missed. The missing band grows with `eta`.
- **Harnack tracing darkens the seams.** The gradient of `f` is zero along those lines, so the stopping test becomes very strict there. Nearby rays take many tiny steps and can run out of `MAX_ITERS`, and the normal is unreliable. This only happens at the level `f = 0`, where the planes cross.

## Building

You need CMake and a C++ compiler. GLFW, GLM and GLAD are included in the repo.

```bash
mkdir build
cd build
cmake ..
```

- **Linux / macOS:** run `make` in the `build` directory. Some Linux distributions need extra packages for GLFW; CMake lists them during the step above.
- **Windows:** open the generated Visual Studio solution (`.sln` or `.slnx`) in `build`, right-click `learnply2` in Solution Explorer and choose **Build**.

Shaders are embedded in the executable when the project is configured. If you add a shader, add it to `RESOURCES` in `CMakeLists.txt` and re-run `cmake ..`. If you add a source file, add it to `add_executable` in the same file.

## Running

From the `build` directory:

```bash
./learnply2
```

In Visual Studio, right-click `learnply2`, choose **Set as Startup Project**, then press F5.

The program needs OpenGL 3.3 or newer. It opens a window showing the spherical harmonic scene, ray traced with Harnack tracing. Shader compile errors are printed in the terminal at startup.

### Controls

- **Left-drag:** rotate the camera
- **Ctrl + left-drag:** pan
- **Scroll:** zoom
- **M:** switch between Harnack tracing (the default) and fixed-step marching
- **Up / Down arrows:** double / halve the fixed step size `eta` (starts at 0.01, range 0.00125 to 0.64). Only affects fixed-step marching.
- **P:** switch between perspective and orthographic
- **R:** reset the camera
- **Esc:** quit

## Project structure

- `src/main.cpp`: window, input, and sending the camera and settings to the shader each frame
- `src/camera.*`: orbit camera
- `src/shader.*`: compiles and links shaders
- `shaders/quad.vert`: vertex shader for the full-screen quad
- `shaders/raytrace.frag`: the ray tracer: the scene function `f` and its gradient, ray setup and clipping, Harnack tracing, fixed-step marching with bisection, and shading
- `glfw-3.5.1/`, `glm/`, `glad/`: libraries
- `cmake/`: scripts that embed the shaders in the executable
