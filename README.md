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
- Fixed-step ray marching with bisection to refine each hit.
- Lambert + ambient shading, with normals from the function's gradient.
- Step size (`eta`) adjustable with the arrow keys, to show the trade-off between speed and holes.
- Orbit camera: drag to rotate, Ctrl-drag to pan, scroll to zoom.

Planned:

- Harnack tracing, and a key to switch between it and fixed-step marching.
- The spherical harmonic and nonplanar polygon scenes. Polygons use Biot–Savart normals.
- A heatmap mode that colors each pixel by its step count.
- On-GPU measurements: frame time from timer queries, and average steps per pixel.
- Stretch goals: over-stepping acceleration, a comparison of stopping conditions, and more of the paper's scenes (polygons with holes, knots, point clouds, gyroid).

## Steps

1. **Setup** (done): full-screen quad, camera uniforms, one ray per pixel.
2. **Baseline** (done): a fixed-step marcher with bisection and shading, tested on a sphere.
3. **Harnack tracing** (next): Algorithm 1 on the spherical harmonic scene.
4. **Nonplanar polygons:** solid angle, Algorithm 2, Biot–Savart normals.
5. **Measurements:** timings, step counts, heatmap, comparison with the authors' shaders.
6. **Write-up and presentation.**

## How it works

The C++ program draws a single quad that covers the window, so the fragment shader runs once for every pixel. For each pixel, `shaders/raytrace.frag`:

1. **Builds a ray.** The pixel's screen position is unprojected through the inverse view-projection matrix at the near and far planes, giving the ray's origin and direction.
2. **Finds where the ray hits the surface.** The shape is defined by a function `f(x)`: negative inside, zero on the surface, positive outside. The marcher steps along the ray by `eta` until `f` changes sign, then bisection narrows down the exact hit.
3. **Shades the hit.** The gradient of `f` at the hit point gives the surface normal. Brightness is `0.3` ambient plus `0.7` times how directly the normal faces a fixed light (`max(dot(n, l), 0)`).

Pixels whose ray never crosses the surface are drawn black. No mesh is stored anywhere: changing `f` changes the shape. The scene is currently a test sphere, `f = length(x) - 1`.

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

The program needs OpenGL 3.3 or newer. It opens a window showing a shaded sphere, ray traced with fixed-step marching. Shader compile errors are printed in the terminal at startup.

### Controls

- **Left-drag:** rotate the camera
- **Ctrl + left-drag:** pan
- **Scroll:** zoom
- **Up / Down arrows:** double / halve the fixed step size `eta` (starts at 0.01, range about 0.00125 to 0.64)
- **P:** switch between perspective and orthographic
- **R:** reset the camera
- **Esc:** quit

## Project structure

- `src/main.cpp`: window, input, and sending the camera and settings to the shader each frame
- `src/camera.*`: orbit camera
- `src/shader.*`: compiles and links shaders
- `shaders/quad.vert`: vertex shader for the full-screen quad
- `shaders/raytrace.frag`: the ray tracer (ray setup, marching, bisection, shading)
- `glfw-3.5.1/`, `glm/`, `glad/`: libraries
- `cmake/`: scripts that embed the shaders in the executable
